/**
 * O "cofre": arquivos cifrados, divididos em chunks e guardados no GitHub.
 *
 * Layout no repositório (nada aqui revela nomes, tipos ou conteúdo):
 *   vault/index.enc                 catálogo cifrado (caminhos, tamanhos, tipos...)
 *   vault/o/<id[0:2]>/<id>/m.enc    manifesto cifrado do objeto (permite reconstruir o catálogo)
 *   vault/o/<id[0:2]>/<id>/00000.bin, 00001.bin, ...   chunks cifrados
 *
 * Leitura pública: catálogo (cache curto) -> chunks -> decifra -> responde.
 * Escrita: chunks viram blobs soltos; um único commit atômico referencia
 * chunks + manifestos + catálogo novo (com retry se a branch mudar no meio).
 */
import { createHash } from "node:crypto";
import { chunkSizeFor, githubConfig, limits, MiB, RESERVED_FIRST_SEGMENTS } from "./config";
import { aad, ctx, DecryptError, ENCRYPTION_OVERHEAD, open, randomId, seal } from "./crypto";
import {
  createBlob, createCommit, createTree, fetchObject, getContents, getHead, initRepo, listTree,
  NotFastForward, updateRef, type TreeChange,
} from "./github";
import { kindFor, resolveMime, type Kind } from "./mime";
import { ancestors, baseName, joinPath, normalizePath, parentOf, withSuffix } from "./paths";
import { sniffMimeType } from "./sniff";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SHA_RE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;
const ID_RE = /^[0-9a-f]{32}$/;

export type Entry = {
  path: string;
  id: string;
  size: number;
  mime: string;
  kind: Kind;
  chunkSize: number;
  chunks: number;
  createdAt: string;
  updatedAt: string;
};
export type VaultIndex = { v: 1; updatedAt: string; folders: string[]; files: Entry[] };
export type PublicEntry = Omit<Entry, "id"> & { etag: string };

export const etagOf = (e: Pick<Entry, "id">) => createHash("sha256").update("etag:" + e.id).digest("hex").slice(0, 20);
export const toPublic = ({ id, ...rest }: Entry): PublicEntry => ({ ...rest, etag: etagOf({ id }) });

/* ------------------------------------------------------------------ layout */

const root = () => githubConfig().vaultRoot;
export const indexPath = () => `${root()}/index.enc`;
const objDir = (id: string) => `${root()}/o/${id.slice(0, 2)}/${id}`;
export const chunkPath = (id: string, i: number) => `${objDir(id)}/${String(i).padStart(5, "0")}.bin`;
export const manifestPath = (id: string) => `${objDir(id)}/m.enc`;
const objectFiles = (e: Pick<Entry, "id" | "chunks">): string[] => {
  const out = [manifestPath(e.id)];
  for (let i = 0; i < e.chunks; i++) out.push(chunkPath(e.id, i));
  return out;
};

/* ------------------------------------------------------------------- index */

type Cached = { index: VaultIndex; map: Map<string, Entry>; etag: string | null; at: number };
let cache: Cached | null = null;
let inflight: Promise<Cached> | null = null;
let lastMissRefresh = 0;
const INDEX_TTL_MS = 8000;

const emptyIndex = (): VaultIndex => ({ v: 1, updatedAt: new Date().toISOString(), folders: [], files: [] });

function decodeIndex(buf: Buffer): VaultIndex {
  const idx = JSON.parse(open(buf, ctx.index(), aad.index()).toString("utf8")) as VaultIndex;
  if (idx.v !== 1 || !Array.isArray(idx.files)) throw new Error("Catálogo com formato desconhecido.");
  idx.folders ||= [];
  return idx;
}
const encodeIndex = (idx: VaultIndex) => seal(Buffer.from(JSON.stringify(idx)), ctx.index(), aad.index());
const toCached = (index: VaultIndex, etag: string | null): Cached => ({
  index,
  map: new Map(index.files.map((f) => [f.path, f])),
  etag,
  at: Date.now(),
});

export async function loadIndex(opts: { force?: boolean } = {}): Promise<Cached> {
  if (cache && !opts.force && Date.now() - cache.at < INDEX_TTL_MS) return cache;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const r = await getContents(indexPath(), undefined, cache?.etag);
      if (r.status === 304 && cache) {
        cache.at = Date.now();
        return cache;
      }
      if (r.status === 404) {
        cache = toCached(emptyIndex(), null);
        return cache;
      }
      if (r.status === 200) {
        cache = toCached(decodeIndex(r.body), r.etag);
        return cache;
      }
      return cache ?? toCached(emptyIndex(), null);
    } catch (e) {
      // Estabilidade: se o GitHub falhar, continua servindo com o último catálogo conhecido.
      if (cache) {
        cache.at = Date.now() - INDEX_TTL_MS + 2000;
        return cache;
      }
      throw e;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

async function readIndexAt(commit: string): Promise<VaultIndex> {
  const r = await getContents(indexPath(), commit);
  return r.status === 200 ? decodeIndex(r.body) : emptyIndex();
}

export async function lookup(path: string): Promise<Entry | null> {
  let c = await loadIndex();
  const hit = c.map.get(path);
  if (hit) return hit;
  // Miss: pode ser um upload recente em outra instância. Reconsulta (no máx. a cada 5 s).
  if (Date.now() - lastMissRefresh > 5000) {
    lastMissRefresh = Date.now();
    c = await loadIndex({ force: true });
    return c.map.get(path) ?? null;
  }
  return null;
}

/* ------------------------------------------------------- escrita (commits) */

type Plan<T> = { changes: TreeChange[]; result: T };

async function transact<T>(message: string, plan: (idx: VaultIndex) => Promise<Plan<T>>): Promise<T> {
  for (let attempt = 0; attempt < 7; attempt++) {
    let head = await getHead();
    if (!head) {
      await initRepo();
      head = await getHead();
      if (!head) throw new Error("Não consegui inicializar o repositório (branch inexistente?).");
    }
    const idx = await readIndexAt(head.commit);
    const { changes, result } = await plan(idx);
    idx.updatedAt = new Date().toISOString();
    idx.files.sort((a, b) => a.path.localeCompare(b.path));
    idx.folders = [...new Set(idx.folders)].sort();

    const seen = new Set<string>();
    const unique = changes.filter((c) => (seen.has(c.path) ? false : (seen.add(c.path), true)));
    const indexSha = await createBlob(encodeIndex(idx));
    const tree = await createTree(head.tree, [...unique, { path: indexPath(), sha: indexSha }]);
    const commit = await createCommit(message, tree, head.commit);
    try {
      await updateRef(commit);
    } catch (e) {
      if (e instanceof NotFastForward) {
        await sleep(200 * (attempt + 1) + Math.random() * 300);
        continue;
      }
      throw e;
    }
    cache = toCached(idx, null);
    cache.at = 0; // força revalidar (ETag) no próximo acesso
    return result;
  }
  throw new Error("Muitos conflitos de gravação simultâneos. Tente de novo.");
}

/* ---------------------------------------------------------------- validação */

export function assertAllowedPath(p: string): string {
  const path = normalizePath(p);
  const first = path.split("/")[0];
  if (RESERVED_FIRST_SEGMENTS.has(first)) {
    throw new Error(`"${first}" é um nome reservado do sistema — use outra pasta/nome.`);
  }
  return path;
}

function hasFolder(idx: VaultIndex, path: string): boolean {
  const p = path + "/";
  return idx.folders.some((f) => f === path || f.startsWith(p)) || idx.files.some((f) => f.path.startsWith(p));
}

function checkSlot(idx: VaultIndex, map: Map<string, Entry>, path: string, ignore?: Set<string>) {
  if (hasFolder(idx, path)) throw new Error(`Já existe uma pasta chamada "${path}".`);
  for (const a of ancestors(parentOf(path)).filter(Boolean)) {
    const f = map.get(a);
    if (f && !ignore?.has(a)) throw new Error(`"${a}" é um arquivo, não dá pra criar algo dentro dele.`);
  }
}

/* ------------------------------------------------------------------ upload */

export async function putChunk(id: string, index: number, data: Buffer): Promise<{ sha: string; bytes: number; sniff: string | null }> {
  if (!ID_RE.test(id)) throw new Error("ID de upload inválido.");
  if (!Number.isInteger(index) || index < 0 || index > 99999) throw new Error("Índice de chunk inválido.");
  const max = limits().largeChunkSize;
  if (data.length > max) throw new Error(`Chunk maior que o permitido (${max} bytes).`);
  const sealed = seal(data, ctx.chunk(id), aad.chunk(id, index));
  const sha = await createBlob(sealed);
  return { sha, bytes: sealed.length, sniff: index === 0 ? sniffMimeType(data) : null };
}

export type UploadItem = {
  id: string;
  path: string;
  size: number;
  chunkSize: number;
  chunkShas: string[];
  sniff?: string | null;
  lastModified?: number;
};
export type ConflictMode = "replace" | "rename" | "skip";

export async function commitUploads(
  items: UploadItem[],
  onConflict: ConflictMode = "replace",
  extraRemovals: string[] = []
): Promise<{ saved: { path: string; requested: string }[]; skipped: string[] }> {
  if (!items.length) return { saved: [], skipped: [] };
  const lim = limits();
  for (const it of items) {
    if (!ID_RE.test(it.id)) throw new Error("ID de upload inválido.");
    if (!Number.isFinite(it.size) || it.size < 0 || it.size > lim.maxFileSize) {
      throw new Error(`Arquivo acima do limite de ${Math.round(lim.maxFileSize / MiB)} MB.`);
    }
    if (!Number.isInteger(it.chunkSize) || it.chunkSize < 16 * 1024 || it.chunkSize > lim.largeChunkSize) throw new Error("Tamanho de chunk inválido.");
    const expected = it.size === 0 ? 0 : Math.ceil(it.size / it.chunkSize);
    if (it.chunkShas.length !== expected || !it.chunkShas.every((s) => SHA_RE.test(s))) {
      throw new Error("Lista de chunks inconsistente com o tamanho do arquivo.");
    }
  }

  const label = items.length === 1 ? "1 arquivo" : `${items.length} arquivos`;
  return transact(`vault: +${label}`, async (idx) => {
    const map = new Map(idx.files.map((f) => [f.path, f]));
    const changes: TreeChange[] = extraRemovals.map((p) => ({ path: p, sha: null }));
    const saved: { path: string; requested: string }[] = [];
    const skipped: string[] = [];
    const now = new Date().toISOString();

    for (const it of items) {
      const requested = assertAllowedPath(it.path);
      let path = requested;
      const existing = map.get(path);
      if (existing) {
        if (onConflict === "skip") { skipped.push(requested); continue; }
        if (onConflict === "rename") {
          let n = 2;
          while (map.has(withSuffix(requested, n))) n++;
          path = withSuffix(requested, n);
        }
      }
      const replacing = onConflict === "replace" ? map.get(path) : undefined;
      checkSlot(idx, map, path, replacing ? new Set() : undefined);

      const mime = resolveMime(path, it.sniff ?? null);
      const entry: Entry = {
        path, id: it.id, size: it.size, mime, kind: kindFor(path, mime), chunkSize: it.chunkSize,
        chunks: it.chunkShas.length, createdAt: replacing?.createdAt ?? now, updatedAt: now,
      };
      const manifest = seal(Buffer.from(JSON.stringify({ v: 1, ...entry })), ctx.manifest(it.id), aad.manifest(it.id));
      const manifestSha = await createBlob(manifest);

      if (replacing) for (const p of objectFiles(replacing)) changes.push({ path: p, sha: null });
      changes.push({ path: manifestPath(it.id), sha: manifestSha });
      it.chunkShas.forEach((sha, i) => changes.push({ path: chunkPath(it.id, i), sha }));

      map.set(path, entry);
      saved.push({ path, requested });
    }
    idx.files = [...map.values()];
    return { changes, result: { saved, skipped } };
  });
}

/* --------------------------------------------------- mover / apagar / pastas */

function underPrefix(path: string, prefix: string) {
  return path === prefix || path.startsWith(prefix + "/");
}

export async function deletePaths(paths: string[]): Promise<{ files: number }> {
  const targets = paths.map((p) => normalizePath(p));
  return transact(`vault: -${targets.length}`, async (idx) => {
    const changes: TreeChange[] = [];
    let files = 0;
    idx.files = idx.files.filter((f) => {
      if (!targets.some((t) => underPrefix(f.path, t))) return true;
      for (const p of objectFiles(f)) changes.push({ path: p, sha: null });
      files++;
      return false;
    });
    idx.folders = idx.folders.filter((f) => !targets.some((t) => underPrefix(f, t)));
    return { changes, result: { files } };
  });
}

export async function makeFolder(path: string): Promise<void> {
  const p = assertAllowedPath(path);
  await transact("vault: pasta", async (idx) => {
    const map = new Map(idx.files.map((f) => [f.path, f]));
    if (map.has(p)) throw new Error(`Já existe um arquivo chamado "${p}".`);
    checkSlot(idx, map, p);
    idx.folders.push(...ancestors(p));
    return { changes: [], result: undefined };
  });
}

/** Move/renomeia arquivos e pastas. `pairs` = [origem, destino] (destino é o novo caminho completo). */
export async function relocate(pairs: [string, string][], onConflict: "fail" | "rename" = "fail"): Promise<{ moved: number; renamed: { from: string; to: string }[] }> {
  const norm = pairs.map(([a, b]) => [normalizePath(a), assertAllowedPath(b)] as [string, string]);
  return transact(`vault: move ${norm.length}`, async (idx) => {
    const byPath = new Map(idx.files.map((f) => [f.path, f]));
    const moves: { entry: Entry; to: string }[] = [];
    const folderMoves: [string, string][] = [];

    for (const [from, to] of norm) {
      if (from === to) continue;
      if (to.startsWith(from + "/")) throw new Error(`Não dá pra mover "${from}" para dentro de si mesma.`);
      const file = byPath.get(from);
      if (file) {
        moves.push({ entry: file, to });
      } else if (hasFolder(idx, from)) {
        folderMoves.push([from, to]);
        for (const f of idx.files) if (f.path.startsWith(from + "/")) moves.push({ entry: f, to: to + f.path.slice(from.length) });
      } else {
        throw new Error(`"${from}" não existe.`);
      }
    }

    const moving = new Set(moves.map((m) => m.entry.path));
    const taken = new Set(idx.files.filter((f) => !moving.has(f.path)).map((f) => f.path));
    const renamed: { from: string; to: string }[] = [];
    const changes: TreeChange[] = [];
    const now = new Date().toISOString();

    for (const m of moves) {
      let to = m.to;
      if (taken.has(to)) {
        if (onConflict === "fail") throw new Error(`Já existe um arquivo em "${to}".`);
        let n = 2;
        while (taken.has(withSuffix(m.to, n))) n++;
        to = withSuffix(m.to, n);
      }
      for (const a of ancestors(parentOf(to)).filter(Boolean)) {
        if (taken.has(a)) throw new Error(`"${a}" é um arquivo, não dá pra mover algo para dentro dele.`);
      }
      if (hasFolder({ ...idx, files: idx.files.filter((f) => !moving.has(f.path)) }, to)) throw new Error(`Já existe uma pasta chamada "${to}".`);
      taken.add(to);
      if (to !== m.to) renamed.push({ from: m.entry.path, to });
      m.entry.path = to;
      m.entry.updatedAt = now;
      const manifest = seal(Buffer.from(JSON.stringify({ v: 1, ...m.entry })), ctx.manifest(m.entry.id), aad.manifest(m.entry.id));
      changes.push({ path: manifestPath(m.entry.id), sha: await createBlob(manifest) });
    }

    // pastas explícitas acompanham a mudança
    for (const [from, to] of folderMoves) {
      idx.folders = idx.folders.map((f) => (underPrefix(f, from) ? to + f.slice(from.length) : f));
      idx.folders.push(...ancestors(to));
    }
    for (const [, to] of norm.filter(([a]) => !byPath.has(a))) idx.folders.push(...ancestors(to));
    return { changes, result: { moved: moves.length, renamed } };
  });
}

/* ------------------------------------------------------------------ leitura */

const CACHE_BUDGET = 48 * MiB;
let cacheBytes = 0;
const chunkCache = new Map<string, Buffer>();
const chunkInflight = new Map<string, Promise<Buffer>>();

function cacheGet(k: string) {
  const b = chunkCache.get(k);
  if (b) { chunkCache.delete(k); chunkCache.set(k, b); }
  return b;
}
function cachePut(k: string, b: Buffer) {
  if (b.length > CACHE_BUDGET / 4) return;
  chunkCache.set(k, b);
  cacheBytes += b.length;
  while (cacheBytes > CACHE_BUDGET) {
    const first = chunkCache.entries().next().value as [string, Buffer] | undefined;
    if (!first) break;
    chunkCache.delete(first[0]);
    cacheBytes -= first[1].length;
  }
}

export function chunkLength(e: Entry, i: number): number {
  return i < e.chunks - 1 ? e.chunkSize : e.size - (e.chunks - 1) * e.chunkSize;
}

export async function readChunk(e: Entry, i: number): Promise<Buffer> {
  const key = `${e.id}:${i}`;
  const hit = cacheGet(key);
  if (hit) return hit;
  const running = chunkInflight.get(key);
  if (running) return running;
  const p = (async () => {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const enc = await fetchObject(chunkPath(e.id, i));
        if (!enc) throw new Error(`Chunk ${i} não encontrado no GitHub.`);
        const plain = open(enc, ctx.chunk(e.id), aad.chunk(e.id, i));
        if (plain.length !== chunkLength(e, i)) throw new DecryptError("Chunk com tamanho inesperado.");
        cachePut(key, plain);
        return plain;
      } catch (err) {
        last = err;
        if (err instanceof DecryptError && attempt >= 1) break;
        await sleep(150 * (attempt + 1));
      }
    }
    throw last;
  })().finally(() => chunkInflight.delete(key));
  chunkInflight.set(key, p);
  return p;
}

/** Stream dos bytes [start, end] (inclusive). Já resolve o 1º chunk, então erros viram status HTTP certo. */
export async function streamRange(e: Entry, start: number, end: number): Promise<ReadableStream<Uint8Array>> {
  if (e.size === 0) return new ReadableStream({ start: (c) => c.close() });
  const first = Math.floor(start / e.chunkSize);
  const last = Math.floor(end / e.chunkSize);
  const PREFETCH = 4;
  let next = first;
  let cursor = first;
  const pending: Promise<Buffer>[] = [];
  const fill = () => {
    while (pending.length < PREFETCH && next <= last) {
      const p = readChunk(e, next++);
      p.catch(() => {});
      pending.push(p);
    }
  };
  fill();
  const firstBuf = await pending[0]; // propaga erro antes de mandar os headers
  pending[0] = Promise.resolve(firstBuf);
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const p = pending.shift();
      if (!p) return controller.close();
      try {
        const buf = await p;
        fill();
        const base = cursor * e.chunkSize;
        const from = Math.max(start - base, 0);
        const to = Math.min(end - base + 1, buf.length);
        cursor++;
        controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset + from, to - from));
        if (cursor > last) controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
    cancel() {
      pending.length = 0;
      next = last + 1;
    },
  });
}

export class TooLargeError extends Error {}

export async function readAll(e: Entry, maxBytes: number): Promise<Buffer> {
  if (e.size > maxBytes) throw new TooLargeError(`Arquivo maior que ${Math.round(maxBytes / MiB)} MB.`);
  const parts: Buffer[] = new Array(e.chunks);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, e.chunks) }, async () => {
      while (next < e.chunks) {
        const i = next++;
        parts[i] = await readChunk(e, i);
      }
    })
  );
  return Buffer.concat(parts);
}

export async function readPrefix(e: Entry, n: number): Promise<Buffer> {
  const count = Math.min(e.chunks, Math.max(1, Math.ceil(n / e.chunkSize)));
  const parts: Buffer[] = [];
  for (let i = 0; i < count; i++) parts.push(await readChunk(e, i));
  return Buffer.concat(parts).subarray(0, n);
}

/* ------------------------------------------------- arquivos antigos (texto puro) */

const legacyOn = () => (process.env.LEGACY_FALLBACK || "true").toLowerCase() !== "false";
let legacyCache: { at: number; files: Map<string, number> } | null = null;

export async function legacyFiles(force = false): Promise<Map<string, number>> {
  if (!force && legacyCache && Date.now() - legacyCache.at < 60000) return legacyCache.files;
  try {
    const { legacyRoot } = githubConfig();
    const list = await listTree(legacyRoot);
    legacyCache = { at: Date.now(), files: new Map(list.map((f) => [f.path, f.size])) };
  } catch {
    legacyCache = legacyCache ?? { at: Date.now(), files: new Map() };
    legacyCache.at = Date.now() - 45000;
  }
  return legacyCache.files;
}

export async function fetchLegacy(path: string): Promise<Buffer | null> {
  if (!legacyOn()) return null;
  const files = await legacyFiles();
  if (!files.has(path)) return null;
  return fetchObject(`${githubConfig().legacyRoot}/${path}`);
}

async function putAll(id: string, buf: Buffer, chunkSize: number): Promise<{ shas: string[]; sniff: string | null }> {
  const count = buf.length === 0 ? 0 : Math.ceil(buf.length / chunkSize);
  const shas: string[] = new Array(count);
  let sniff: string | null = null;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(3, count) }, async () => {
      while (next < count) {
        const i = next++;
        const r = await putChunk(id, i, buf.subarray(i * chunkSize, (i + 1) * chunkSize));
        shas[i] = r.sha;
        if (i === 0) sniff = r.sniff;
      }
    })
  );
  return { shas, sniff };
}

/** Cifra e move para o cofre os arquivos antigos em texto puro (em lotes, com orçamento de tempo). */
export async function migrateLegacy(budgetMs = 40000): Promise<{ migrated: number; remaining: number; failed: string[] }> {
  const started = Date.now();
  const { legacyRoot } = githubConfig();
  const legacy = await legacyFiles(true);
  const idx = (await loadIndex({ force: true })).map;
  const todo = [...legacy.entries()].filter(([p]) => !RESERVED_FIRST_SEGMENTS.has(p.split("/")[0]));
  let migrated = 0;
  const failed: string[] = [];

  while (todo.length && Date.now() - started < budgetMs) {
    const batch = todo.splice(0, 6);
    const items: UploadItem[] = [];
    const removals: string[] = [];
    for (const [path] of batch) {
      try {
        if (idx.has(path)) { removals.push(`${legacyRoot}/${path}`); continue; } // o cofre já tem; só limpa o original
        const buf = await fetchObject(`${legacyRoot}/${path}`);
        if (!buf) throw new Error("não encontrado");
        const id = randomId();
        const chunkSize = chunkSizeFor(buf.length);
        const { shas, sniff } = await putAll(id, buf, chunkSize);
        items.push({ id, path, size: buf.length, chunkSize, chunkShas: shas, sniff });
        removals.push(`${legacyRoot}/${path}`);
      } catch {
        failed.push(path);
      }
    }
    if (items.length || removals.length) {
      await commitUploads(items, "replace", removals);
      migrated += items.length;
    }
  }
  legacyCache = null;
  const left = (await legacyFiles(true)).size;
  return { migrated, remaining: left, failed };
}

/* ------------------------------------------------------------- manutenção */

/** Reconstrói o catálogo lendo os manifestos (recuperação se o index.enc se perder). */
export async function reindex(): Promise<{ recovered: number; skipped: number }> {
  const tree = await listTree(root() + "/o");
  const byId = new Map<string, { manifest: boolean; chunks: Set<number> }>();
  for (const t of tree) {
    const m = /^[0-9a-f]{2}\/([0-9a-f]{32})\/(m\.enc|(\d{5})\.bin)$/.exec(t.path);
    if (!m) continue;
    const o = byId.get(m[1]) ?? { manifest: false, chunks: new Set<number>() };
    if (m[2] === "m.enc") o.manifest = true; else o.chunks.add(Number(m[3]));
    byId.set(m[1], o);
  }
  const found: Entry[] = [];
  let skipped = 0;
  const ids = [...byId.entries()].filter(([, o]) => o.manifest);
  let next = 0;
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      while (next < ids.length) {
        const [id, o] = ids[next++];
        try {
          const enc = await fetchObject(manifestPath(id));
          if (!enc) throw new Error("sem manifesto");
          const e = JSON.parse(open(enc, ctx.manifest(id), aad.manifest(id)).toString("utf8")) as Entry & { v: number };
          for (let i = 0; i < e.chunks; i++) if (!o.chunks.has(i)) throw new Error("chunk faltando");
          const entry: Partial<Entry> & { v?: number } = { ...e };
          delete entry.v;
          found.push(entry as Entry);
        } catch {
          skipped++;
        }
      }
    })
  );
  await transact("vault: reindex", async (idx) => {
    idx.files = found;
    return { changes: [], result: undefined };
  });
  return { recovered: found.length, skipped };
}

export async function vaultStatus() {
  const c = await loadIndex({ force: true });
  const files = c.index.files;
  const legacy = legacyOn() ? (await legacyFiles(true)).size : 0;
  return {
    files: files.length,
    folders: c.index.folders.length,
    bytes: files.reduce((s, f) => s + f.size, 0),
    chunks: files.reduce((s, f) => s + f.chunks, 0),
    encryptedBytes: files.reduce((s, f) => s + f.size + f.chunks * ENCRYPTION_OVERHEAD, 0),
    legacy,
    updatedAt: c.index.updatedAt,
  };
}

export { baseName, joinPath };
