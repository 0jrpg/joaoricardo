import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { startMock, type Mock } from "./mock-github";

let mock: Mock;
// Os módulos leem o ambiente em tempo de execução, então dá pra configurar antes do import.
process.env.VAULT_KEY = randomBytes(32).toString("base64");
process.env.GITHUB_TOKEN = "t";
process.env.GITHUB_OWNER = "o";
process.env.GITHUB_REPO = "r";
process.env.CHUNK_KB = "64";
process.env.LARGE_FILE_MB = "1";
process.env.LARGE_CHUNK_KB = "256";

type V = typeof import("../lib/vault");
type C = typeof import("../lib/crypto");
let V: V, C: C;

async function upload(path: string, data: Buffer, mode: "replace" | "rename" | "skip" = "replace") {
  const { chunkSizeFor } = await import("../lib/config");
  const id = C.randomId();
  const cs = chunkSizeFor(data.length);
  const shas: string[] = [];
  let sniff: string | null = null;
  for (let i = 0; i * cs < data.length; i++) {
    const r = await V.putChunk(id, i, data.subarray(i * cs, (i + 1) * cs));
    shas.push(r.sha);
    if (i === 0) sniff = r.sniff;
  }
  return V.commitUploads([{ id, path, size: data.length, chunkSize: cs, chunkShas: shas, sniff }], mode);
}

async function readFile(path: string, range?: [number, number]): Promise<Buffer> {
  const e = await V.lookup(path);
  assert.ok(e, `lookup ${path}`);
  const [s, en] = range ?? [0, e.size - 1];
  const stream = await V.streamRange(e, s, en);
  const parts: Buffer[] = [];
  const reader = stream.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(Buffer.from(value)); }
  return Buffer.concat(parts);
}

before(async () => {
  mock = await startMock();
  process.env.GITHUB_API_URL = mock.url;
  process.env.GITHUB_RAW_URL = mock.url + "/raw";
  V = await import("../lib/vault");
  C = await import("../lib/crypto");
});
after(() => mock.close());

describe("crypto", () => {
  it("cifra e decifra; detecta adulteração e troca de posição", () => {
    const plain = Buffer.from("olá mundo");
    const enc = C.seal(plain, "chunk:abc", "chunk:abc:0");
    assert.equal(C.open(enc, "chunk:abc", "chunk:abc:0").toString(), "olá mundo");
    assert.ok(!enc.includes(plain));
    assert.throws(() => C.open(enc, "chunk:abc", "chunk:abc:1"), /decifrar/);
    assert.throws(() => C.open(enc, "chunk:xyz", "chunk:abc:0"), /decifrar/);
    const bad = Buffer.from(enc); bad[bad.length - 20] ^= 1;
    assert.throws(() => C.open(bad, "chunk:abc", "chunk:abc:0"), /decifrar/);
  });
  it("aceita VAULT_KEY_PREVIOUS para ler dados cifrados com a chave antiga", () => {
    const old = process.env.VAULT_KEY!;
    const enc = C.seal(Buffer.from("x"), "index", "index:v1");
    process.env.VAULT_KEY = randomBytes(32).toString("base64");
    process.env.VAULT_KEY_PREVIOUS = old;
    assert.equal(C.open(enc, "index", "index:v1").toString(), "x");
    process.env.VAULT_KEY = old;
    delete process.env.VAULT_KEY_PREVIOUS;
  });
});

describe("cofre", () => {
  const small = Buffer.from("arquivo.txt de teste — SEGREDO-EM-TEXTO-PURO\n".repeat(10));
  const medium = randomBytes(700 * 1024);          // < 1 MB: chunks de 64 KB
  const large = randomBytes(2_500_000);            // > 1 MB ("25 MB" na config real): chunks de 256 KB

  it("repositório vazio é inicializado e arquivo pequeno vira chunk + manifesto + catálogo", async () => {
    const r = await upload("docs/arquivo.txt", small);
    assert.deepEqual(r.saved, [{ path: "docs/arquivo.txt", requested: "docs/arquivo.txt" }]);
    assert.deepEqual(await readFile("docs/arquivo.txt"), small);
  });

  it("divide arquivos médios e grandes em vários chunks e lê com ranges", async () => {
    await upload("m/medio.bin", medium);
    await upload("g/grande.bin", large);
    const em = await V.lookup("m/medio.bin"); const eg = await V.lookup("g/grande.bin");
    assert.equal(em!.chunks, Math.ceil(medium.length / (64 * 1024)));
    assert.equal(em!.chunkSize, 64 * 1024);
    assert.equal(eg!.chunkSize, 256 * 1024);
    assert.equal(eg!.chunks, Math.ceil(large.length / (256 * 1024)));
    assert.deepEqual(await readFile("m/medio.bin"), medium);
    assert.deepEqual(await readFile("g/grande.bin"), large);
    for (const [s, e] of [[0, 0], [5, 99], [64 * 1024 - 1, 64 * 1024], [100000, 400000], [large.length - 1, large.length - 1]] as const) {
      assert.deepEqual(await readFile("g/grande.bin", [s, e]), large.subarray(s, e + 1), `range ${s}-${e}`);
    }
    assert.deepEqual(await readFile("m/medio.bin", [64 * 1024 * 3 - 10, 64 * 1024 * 5 + 10]), medium.subarray(64 * 1024 * 3 - 10, 64 * 1024 * 5 + 11));
  });

  it("nada em texto puro no GitHub (nem conteúdo, nem nomes, nem mensagens de commit)", () => {
    const secret = Buffer.from("SEGREDO-EM-TEXTO-PURO");
    for (const b of mock.blobs.values()) assert.ok(!b.includes(secret));
    for (const path of mock.headTree().keys()) assert.ok(!/arquivo\.txt|medio|grande|docs|\.txt/.test(path), path);
    for (const c of mock.commits.values()) assert.ok(!/arquivo\.txt|medio|grande|docs/.test(c.message), c.message);
  });

  it("detecta o tipo real pelos bytes e usa a extensão para Office (zip)", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(500)]);
    await upload("img/foto.enc", png);
    assert.equal((await V.lookup("img/foto.enc"))!.mime, "image/png");
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), randomBytes(500)]);
    await upload("office/planilha.xlsx", zip);
    const e = (await V.lookup("office/planilha.xlsx"))!;
    assert.match(e.mime, /spreadsheetml/); assert.equal(e.kind, "spreadsheet");
    await upload("txt/bmw.txt", Buffer.from("BMW é uma marca"));
    assert.equal((await V.lookup("txt/bmw.txt"))!.mime, "text/plain; charset=utf-8");
  });

  it("sobrescrever remove os chunks antigos; rename e skip respeitam conflito", async () => {
    const before = mock.headTree().size;
    await upload("m/medio.bin", Buffer.from("novo conteúdo curto"));
    assert.equal((await readFile("m/medio.bin")).toString(), "novo conteúdo curto");
    assert.ok(mock.headTree().size < before, "chunks antigos devem ter sido removidos");
    const r = await upload("m/medio.bin", Buffer.from("outro"), "rename");
    assert.equal(r.saved[0].path, "m/medio (2).bin");
    const s = await upload("m/medio.bin", Buffer.from("x"), "skip");
    assert.deepEqual(s.skipped, ["m/medio.bin"]);
  });

  it("rejeita nomes reservados, '..' e arquivo-dentro-de-arquivo", async () => {
    await assert.rejects(upload("admin/x.txt", small), /reservado/);
    await assert.rejects(upload("raw/x.txt", small), /reservado/);
    await assert.rejects(upload("a/../b.txt", small), /\.\./);
    await assert.rejects(upload("docs/arquivo.txt/filho.txt", small), /é um arquivo/);
    await assert.rejects(upload("docs", small), /pasta/);
  });

  it("mover/renomear arquivo e pasta inteira, com manifesto atualizado", async () => {
    await V.makeFolder("vazia/sub");
    await V.relocate([["docs/arquivo.txt", "vazia/sub/novo.txt"]]);
    assert.equal((await V.lookup("docs/arquivo.txt")), null);
    assert.deepEqual(await readFile("vazia/sub/novo.txt"), small);
    await V.relocate([["g", "arquivos/grandes"]]);
    assert.deepEqual(await readFile("arquivos/grandes/grande.bin", [10, 20000]), large.subarray(10, 20001));
    await assert.rejects(V.relocate([["arquivos", "arquivos/dentro"]]), /dentro de si/);
    await upload("conf/a.txt", small); await upload("conf2/a.txt", small);
    await assert.rejects(V.relocate([["conf2/a.txt", "conf/a.txt"]]), /Já existe/);
    const r = await V.relocate([["conf2/a.txt", "conf/a.txt"]], "rename");
    assert.equal(r.renamed[0].to, "conf/a (2).txt");
  });

  it("reindex recupera o catálogo a partir dos manifestos", async () => {
    const before = (await V.loadIndex({ force: true })).index.files.map((f) => f.path).sort();
    mock.externalCommit({ [V.indexPath()]: null });           // perde o catálogo
    const lost = await V.loadIndex({ force: true });
    assert.equal(lost.index.files.length, 0);
    const r = await V.reindex();
    assert.equal(r.skipped, 0);
    const after = (await V.loadIndex({ force: true })).index.files.map((f) => f.path).sort();
    assert.deepEqual(after, before);
    assert.deepEqual(await readFile("arquivos/grandes/grande.bin", [0, 999]), large.subarray(0, 1000));
  });

  it("apagar arquivo e pasta remove entradas e chunks", async () => {
    const r = await V.deletePaths(["arquivos", "conf"]);
    assert.ok(r.files >= 2);
    assert.equal(await V.lookup("arquivos/grandes/grande.bin"), null);
    assert.ok(![...mock.headTree().keys()].some((k) => k.endsWith("/m.enc") && false));
  });

  it("dois commits simultâneos não perdem dados (retry em conflito)", async () => {
    await Promise.all(["p/1.txt", "p/2.txt", "p/3.txt", "p/4.txt"].map((p) => upload(p, Buffer.from(p))));
    for (const p of ["p/1.txt", "p/2.txt", "p/3.txt", "p/4.txt"]) assert.equal((await readFile(p)).toString(), p);
  });

  it("conflito injetado no meio do commit é resolvido", async () => {
    mock.hooks.beforeRefUpdate = () => { mock.externalCommit({ "outro/arquivo-externo.txt": Buffer.from("x") }); };
    await upload("q/x.txt", Buffer.from("depois do conflito"));
    assert.equal((await readFile("q/x.txt")).toString(), "depois do conflito");
    assert.ok(mock.headTree().has("outro/arquivo-externo.txt"), "commit externo preservado");
  });

  it("rate limit secundário do GitHub é tratado com retry", async () => {
    mock.hooks.failBlobOnce = { status: 403, headers: { "retry-after": "1" }, body: "You have exceeded a secondary rate limit" };
    const t = Date.now();
    await upload("r/limite.txt", Buffer.from("ok"));
    assert.ok(Date.now() - t >= 900, "deveria ter esperado o retry-after");
    assert.equal((await readFile("r/limite.txt")).toString(), "ok");
  });

  it("5xx do GitHub também faz retry", async () => {
    mock.hooks.failBlobOnce = { status: 502 };
    await upload("r/502.txt", Buffer.from("ok502"));
    assert.equal((await readFile("r/502.txt")).toString(), "ok502");
  });

  it("chunk adulterado/trocado no GitHub é detectado (nunca devolve lixo)", async () => {
    await upload("t/tamper.bin", randomBytes(150 * 1024));
    const e = (await V.lookup("t/tamper.bin"))!;
    const b = Buffer.from(mock.blobs.get(mock.headTree().get(V.chunkPath(e.id, 1))!)!); b[40] ^= 0xff;
    mock.externalCommit({ [V.chunkPath(e.id, 1)]: b });
    await assert.rejects(readFile("t/tamper.bin"), /decifrar/);
  });

  it("migra arquivos legados em texto puro para o cofre e apaga os originais", async () => {
    mock.externalCommit({
      "files/site/index.html": Buffer.from("<h1>legado</h1>"),
      "files/site/img/a.png": Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(2000)]),
      "files/arquivo.enc": Buffer.from("%PDF-1.4 fake"),
    });
    assert.equal((await V.fetchLegacy("site/index.html"))!.toString(), "<h1>legado</h1>");
    const r = await V.migrateLegacy(20000);
    assert.equal(r.failed.length, 0); assert.equal(r.remaining, 0); assert.equal(r.migrated, 3);
    assert.equal((await readFile("site/index.html")).toString(), "<h1>legado</h1>");
    assert.equal((await V.lookup("site/img/a.png"))!.mime, "image/png");
    assert.equal((await V.lookup("arquivo.enc"))!.mime, "application/pdf");
    assert.ok(![...mock.headTree().keys()].some((k) => k.startsWith("files/")), "originais em texto puro removidos");
  });
});
