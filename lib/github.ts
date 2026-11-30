/**
 * Cliente mínimo e resiliente do GitHub (REST). Todo o "armazenamento" do CDN
 * passa por aqui. Tem retry com backoff para erros de rede/5xx/429 e para os
 * rate limits primário e secundário do GitHub.
 */
import { githubConfig } from "./config";

export class GitHubError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
  }
}
export class NotFastForward extends Error {
  constructor() {
    super("A branch mudou durante a gravação (não é fast-forward).");
    this.name = "NotFastForward";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function headers(extra?: Record<string, string>): Record<string, string> {
  const { token } = githubConfig();
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "cdn-joaoricardo",
    ...extra,
  };
}

function repoUrl(): string {
  const { api, owner, repo } = githubConfig();
  return `${api}/repos/${owner}/${repo}`;
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

async function isRateLimited(res: Response): Promise<boolean> {
  if (res.status === 429) return true;
  if (res.status !== 403) return false;
  if (res.headers.get("retry-after") || res.headers.get("x-ratelimit-remaining") === "0") return true;
  try {
    return /rate limit|abuse|too many/i.test(await res.clone().text());
  } catch {
    return false;
  }
}

function retryDelay(res: Response | null, attempt: number): number {
  const ra = res?.headers.get("retry-after");
  if (ra && Number(ra) > 0) return Math.min(Number(ra) * 1000, 15000);
  const reset = res?.headers.get("x-ratelimit-reset");
  if (reset && res?.headers.get("x-ratelimit-remaining") === "0") {
    const ms = Number(reset) * 1000 - Date.now();
    if (ms > 0) return Math.min(ms + 250, 15000);
  }
  return Math.min(400 * 2 ** attempt, 8000) + Math.floor(Math.random() * 250);
}

export async function ghFetch(
  url: string,
  init: RequestInit = {},
  opts: { retries?: number; timeoutMs?: number } = {}
): Promise<Response> {
  const retries = opts.retries ?? 4;
  const timeoutMs = opts.timeoutMs ?? 25000;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res: Response | null = null;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    } catch (e) {
      lastErr = e;
      if (attempt === retries) throw e;
      await sleep(retryDelay(null, attempt));
      continue;
    }
    if (res.status >= 500 || (await isRateLimited(res))) {
      if (attempt === retries) return res;
      await sleep(retryDelay(res, attempt));
      continue;
    }
    return res;
  }
  throw lastErr ?? new Error("Falha de rede.");
}

async function json<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new GitHubError(`${what}: HTTP ${res.status} ${body.slice(0, 300)}`, res.status);
  }
  return (await res.json()) as T;
}

export type Head = { commit: string; tree: string };

export async function getHead(): Promise<Head | null> {
  const { branch } = githubConfig();
  const refRes = await ghFetch(`${repoUrl()}/git/ref/heads/${encodeURIComponent(branch)}`, { headers: headers() });
  if (refRes.status === 404 || refRes.status === 409) return null;
  const ref = await json<{ object: { sha: string } }>(refRes, "Ler branch");
  const commit = await json<{ tree: { sha: string } }>(
    await ghFetch(`${repoUrl()}/git/commits/${ref.object.sha}`, { headers: headers() }),
    "Ler commit"
  );
  return { commit: ref.object.sha, tree: commit.tree.sha };
}

/** Repositório recém-criado e vazio não aceita a Git Data API: cria o 1º commit. */
export async function initRepo(): Promise<void> {
  const { vaultRoot, branch } = githubConfig();
  const res = await ghFetch(`${repoUrl()}/contents/${encodePath(vaultRoot)}/README.md`, {
    method: "PUT",
    headers: headers({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      message: "vault: inicializa",
      content: Buffer.from("Cofre criptografado. Todo o conteúdo desta pasta é cifrado (AES-256-GCM).\n").toString("base64"),
      branch,
    }),
  });
  if (!res.ok && res.status !== 422) throw new GitHubError(`Inicializar repositório: HTTP ${res.status} ${await res.text()}`, res.status);
}

export async function createBlob(buf: Buffer): Promise<string> {
  const send = () =>
    ghFetch(`${repoUrl()}/git/blobs`, {
      method: "POST",
      headers: headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ content: buf.toString("base64"), encoding: "base64" }),
    });
  let res = await send();
  // Repositório recém-criado (sem nenhum commit) devolve 409: cria o 1º commit e tenta de novo.
  if (res.status === 409) {
    await initRepo();
    res = await send();
  }
  return (await json<{ sha: string }>(res, "Criar blob")).sha;
}

export type TreeChange = { path: string; sha: string | null };

export async function createTree(baseTree: string, changes: TreeChange[]): Promise<string> {
  const res = await ghFetch(`${repoUrl()}/git/trees`, {
    method: "POST",
    headers: headers({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      base_tree: baseTree,
      tree: changes.map((c) => ({ path: c.path, mode: "100644", type: "blob", sha: c.sha })),
    }),
  });
  return (await json<{ sha: string }>(res, "Criar tree")).sha;
}

export async function createCommit(message: string, tree: string, parent: string): Promise<string> {
  const res = await ghFetch(`${repoUrl()}/git/commits`, {
    method: "POST",
    headers: headers({ "Content-Type": "application/json" }),
    body: JSON.stringify({ message, tree, parents: [parent] }),
  });
  return (await json<{ sha: string }>(res, "Criar commit")).sha;
}

export async function updateRef(sha: string): Promise<void> {
  const { branch } = githubConfig();
  const res = await ghFetch(`${repoUrl()}/git/refs/heads/${encodeURIComponent(branch)}`, {
    method: "PATCH",
    headers: headers({ "Content-Type": "application/json" }),
    body: JSON.stringify({ sha, force: false }),
  });
  if (res.status === 422) throw new NotFastForward();
  if (!res.ok) throw new GitHubError(`Atualizar branch: HTTP ${res.status} ${await res.text()}`, res.status);
}

export type Contents =
  | { status: 200; body: Buffer; etag: string | null }
  | { status: 304 }
  | { status: 404 };

/** Lê um arquivo pela Contents API (até 100 MB). Aceita ETag: 304 não gasta rate limit. */
export async function getContents(path: string, ref?: string, etag?: string | null): Promise<Contents> {
  const { branch } = githubConfig();
  const url = `${repoUrl()}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref || branch)}`;
  const res = await ghFetch(url, {
    headers: headers({ Accept: "application/vnd.github.raw+json", ...(etag ? { "If-None-Match": etag } : {}) }),
  });
  if (res.status === 304) return { status: 304 };
  if (res.status === 404) return { status: 404 };
  if (!res.ok) throw new GitHubError(`Ler ${path}: HTTP ${res.status}`, res.status);
  return { status: 200, body: Buffer.from(await res.arrayBuffer()), etag: res.headers.get("etag") };
}

/**
 * Baixa um arquivo do repositório: primeiro pelo raw.githubusercontent.com
 * (sem custo de rate limit da API), com a Contents API como plano B.
 */
export async function fetchObject(path: string): Promise<Buffer | null> {
  const { raw, owner, repo, branch, token } = githubConfig();
  const url = `${raw}/${owner}/${repo}/${encodeURIComponent(branch)}/${encodePath(path)}`;
  try {
    const res = await ghFetch(url, { headers: { Authorization: `Bearer ${token}`, "User-Agent": "cdn-joaoricardo" } }, { retries: 2, timeoutMs: 20000 });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
  } catch {
    /* cai pro plano B */
  }
  const c = await getContents(path);
  return c.status === 200 ? c.body : null;
}

export async function listTree(prefix: string): Promise<{ path: string; size: number; sha: string }[]> {
  const head = await getHead();
  if (!head) return [];
  const res = await ghFetch(`${repoUrl()}/git/trees/${head.tree}?recursive=1`, { headers: headers() });
  const data = await json<{ truncated?: boolean; tree: { path: string; type: string; size?: number; sha: string }[] }>(res, "Listar árvore");
  if (data.truncated) throw new GitHubError("Árvore grande demais para listar de uma vez (truncada pelo GitHub).", 413);
  const p = prefix ? `${prefix}/` : "";
  return data.tree
    .filter((t) => t.type === "blob" && t.path.startsWith(p))
    .map((t) => ({ path: t.path.slice(p.length), size: t.size ?? 0, sha: t.sha }));
}
