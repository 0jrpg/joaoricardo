/** GitHub falso (em memória) para testar o cofre sem rede. */
import { createHash } from "node:crypto";
import http from "node:http";

const sha1 = (b: Buffer | string) => createHash("sha1").update(b).digest("hex");

export type Mock = {
  url: string;
  close: () => Promise<void>;
  blobs: Map<string, Buffer>;
  trees: Map<string, Map<string, string>>;
  commits: Map<string, { tree: string; parent: string | null; message: string }>;
  state: { head: string | null; calls: Record<string, number> };
  hooks: {
    beforeRefUpdate?: () => Promise<void> | void;
    failBlobOnce?: { status: number; headers?: Record<string, string>; body?: string } | null;
  };
  headTree: () => Map<string, string>;
  /** commit externo (simula outra instância/admin gravando ao mesmo tempo) */
  externalCommit: (files: Record<string, Buffer | null>) => string;
};

export async function startMock(owner = "o", repo = "r", branch = "main"): Promise<Mock> {
  const blobs = new Map<string, Buffer>();
  const trees = new Map<string, Map<string, string>>();
  const commits = new Map<string, { tree: string; parent: string | null; message: string }>();
  const state = { head: null as string | null, calls: {} as Record<string, number> };
  const hooks: Mock["hooks"] = {};
  const count = (k: string) => (state.calls[k] = (state.calls[k] || 0) + 1);

  const treeSha = (m: Map<string, string>) => sha1(JSON.stringify([...m.entries()].sort()));
  const putTree = (m: Map<string, string>) => { const s = treeSha(m); trees.set(s, m); return s; };
  const putBlob = (b: Buffer) => { const s = sha1(Buffer.concat([Buffer.from("blob "), b])); blobs.set(s, b); return s; };
  const mkCommit = (tree: string, parent: string | null, message: string) => {
    const s = sha1(`${tree}|${parent}|${message}|${Math.random()}`);
    commits.set(s, { tree, parent, message });
    return s;
  };
  const headTree = () => (state.head ? trees.get(commits.get(state.head)!.tree)! : new Map<string, string>());
  const pathAt = (ref: string, p: string): string | null => {
    const commit = commits.has(ref) ? ref : ref === branch ? state.head : null;
    if (!commit) return null;
    return trees.get(commits.get(commit)!.tree)!.get(p) ?? null;
  };

  const externalCommit: Mock["externalCommit"] = (files) => {
    const t = new Map(headTree());
    for (const [p, b] of Object.entries(files)) b === null ? t.delete(p) : t.set(p, putBlob(b));
    const c = mkCommit(putTree(t), state.head, "externo");
    state.head = c;
    return c;
  };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const j = () => JSON.parse(body.toString() || "{}");
    const send = (status: number, data?: unknown, headers: Record<string, string> = {}) => {
      if (Buffer.isBuffer(data)) { res.writeHead(status, headers); res.end(data); return; }
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(data === undefined ? "" : JSON.stringify(data));
    };
    const base = `/repos/${owner}/${repo}`;
    const p = u.pathname;
    count(`${req.method} ${p.replace(base, "").replace(/\/[0-9a-f]{40}$/, "/:sha").replace(/\/contents\/.*/, "/contents/*")}`);

    try {
      // raw
      if (p.startsWith(`/raw/${owner}/${repo}/${branch}/`) && req.method === "GET") {
        const path = decodeURIComponent(p.slice(`/raw/${owner}/${repo}/${branch}/`.length));
        const sha = pathAt(branch, path);
        return sha ? send(200, blobs.get(sha)!) : send(404, "404: Not Found");
      }
      if (p === `${base}/git/ref/heads/${branch}` && req.method === "GET") {
        return state.head ? send(200, { object: { sha: state.head } }) : send(409, { message: "Git Repository is empty." });
      }
      if (p.startsWith(`${base}/git/commits/`) && req.method === "GET") {
        const c = commits.get(p.split("/").pop()!);
        return c ? send(200, { tree: { sha: c.tree } }) : send(404, {});
      }
      if (p === `${base}/git/blobs` && req.method === "POST") {
        if (!state.head) return send(409, { message: "Git Repository is empty." });
        if (hooks.failBlobOnce) { const f = hooks.failBlobOnce; hooks.failBlobOnce = null; return send(f.status, f.body ?? { message: "fail" }, f.headers); }
        return send(201, { sha: putBlob(Buffer.from(j().content, "base64")) });
      }
      if (p === `${base}/git/trees` && req.method === "POST") {
        const { base_tree, tree } = j();
        const t = new Map(base_tree ? trees.get(base_tree)! : []);
        for (const e of tree) {
          if (e.sha === null) { if (!t.has(e.path)) return send(422, { message: "GitRPC::BadObjectState" }); t.delete(e.path); }
          else { if (!blobs.has(e.sha)) return send(422, { message: "tree.sha unknown " + e.sha }); t.set(e.path, e.sha); }
        }
        return send(201, { sha: putTree(t) });
      }
      if (p === `${base}/git/commits` && req.method === "POST") {
        const { message, tree, parents } = j();
        return send(201, { sha: mkCommit(tree, parents[0] ?? null, message) });
      }
      if (p === `${base}/git/refs/heads/${branch}` && req.method === "PATCH") {
        const { sha } = j();
        if (hooks.beforeRefUpdate) { const h = hooks.beforeRefUpdate; hooks.beforeRefUpdate = undefined; await h(); }
        const c = commits.get(sha);
        if (!c || c.parent !== state.head) return send(422, { message: "Update is not a fast forward" });
        state.head = sha;
        return send(200, { object: { sha } });
      }
      if (p.startsWith(`${base}/git/trees/`) && req.method === "GET") {
        const t = trees.get(p.split("/").pop()!);
        if (!t) return send(404, {});
        return send(200, { truncated: false, tree: [...t.entries()].map(([path, sha]) => ({ path, type: "blob", sha, size: blobs.get(sha)!.length })) });
      }
      if (p.startsWith(`${base}/contents/`)) {
        const path = decodeURIComponent(p.slice(`${base}/contents/`.length));
        if (req.method === "PUT") {
          const { content } = j();
          const t = new Map(headTree());
          t.set(path, putBlob(Buffer.from(content, "base64")));
          const c = mkCommit(putTree(t), state.head, "init");
          state.head = c;
          return send(201, { commit: { sha: c } });
        }
        const sha = pathAt(u.searchParams.get("ref") || branch, path);
        if (!sha) return send(404, { message: "Not Found" });
        if (req.headers["if-none-match"] === `"${sha}"`) return send(304);
        return send(200, blobs.get(sha)!, { etag: `"${sha}"` });
      }
      send(404, { message: "mock: rota não implementada " + req.method + " " + p });
    } catch (e) {
      send(500, { message: String(e) });
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
    blobs, trees, commits, state, hooks, headTree, externalCommit,
  };
}
