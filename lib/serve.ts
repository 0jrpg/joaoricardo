/**
 * Atende GET/HEAD/OPTIONS de arquivos do CDN (Request/Response padrão, sem
 * depender do Next, para poder testar). Faz: busca no catálogo, ETag/304,
 * Range, streaming dos chunks, visualizações (?view=...) e analytics.
 */
import { autoViewer, cacheControl, limits, MiB } from "./config";
import { DecryptError } from "./crypto";
import { track } from "./analytics";
import { canExtract, ExtractError, extractDocument, imageInfo, tables, toCsv, toHtmlBody, toMarkdown, toText } from "./extract";
import { decodeText } from "./extract/misc";
import { isInlineMime, isTextual, kindFor, opensInViewer, viewsFor, type ViewName } from "./mime";
import { baseName, encodePath, extOf, normalizePath } from "./paths";
import { sniffMimeType } from "./sniff";
import { codeBody, errorPage, VIEWER_CSP, viewerPage } from "./viewer";
import { etagOf, fetchLegacy, lookup, readAll, readPrefix, streamRange, TooLargeError, type Entry } from "./vault";

const VIEW_LIMIT = 25 * MiB;

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Range, If-None-Match, If-Modified-Since, If-Range, Accept",
  "Access-Control-Expose-Headers": "ETag, Content-Length, Content-Range, Accept-Ranges, Link, X-Content-Views, Last-Modified",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Timing-Allow-Origin": "*",
};

const MIME_BY_VIEW: Record<ViewName, string> = {
  meta: "application/json; charset=utf-8",
  json: "application/json; charset=utf-8",
  text: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  html: "text/html; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

function disposition(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data, null, 2) + "\n", {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS, ...headers },
  });
}

function htmlError(title: string, message: string, status: number, extra: Record<string, string> = {}): Response {
  const p = errorPage(title, message, status);
  return new Response(p.html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...CORS, ...extra } });
}

function pathFromUrl(url: URL): { path: string; raw: boolean } | null {
  let segs: string[];
  try { segs = url.pathname.split("/").filter(Boolean).map((s) => decodeURIComponent(s)); } catch { return null; }
  const raw = segs[0] === "raw";
  if (raw) segs = segs.slice(1);
  if (!segs.length) return null;
  try { return { path: normalizePath(segs.join("/")), raw }; } catch { return null; }
}

function viewLinks(url: URL, path: string, views: ViewName[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of views) out[v] = `${url.origin}/${encodePath(path)}?view=${v}`;
  return out;
}

function parseRange(h: string | null, size: number): { start: number; end: number } | "invalid" | null {
  if (!h) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null; // ignora Range malformado/múltiplo
  let start: number, end: number;
  if (m[1] === "") { const n = Number(m[2]); if (n === 0) return "invalid"; start = Math.max(size - n, 0); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) return "invalid";
  return { start, end };
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return header.split(",").some((t) => t.trim().replace(/^W\//, "") === etag);
}

function tap(stream: ReadableStream<Uint8Array>, done: (bytes: number, complete: boolean) => Promise<void>): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const r = await reader.read();
        if (r.done) { c.close(); await done(sent, true); }
        else { sent += r.value.length; c.enqueue(r.value); }
      } catch (e) { c.error(e); await done(sent, false); }
    },
    async cancel(reason) { await reader.cancel(reason).catch(() => {}); await done(sent, false); },
  });
}

export async function serve(req: Request): Promise<Response> {
  const method = req.method.toUpperCase();
  if (method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, "Access-Control-Max-Age": "86400" } });
  if (method !== "GET" && method !== "HEAD") return json({ error: "Método não permitido." }, 405, { Allow: "GET, HEAD, OPTIONS" });
  const head = method === "HEAD";

  const url = new URL(req.url);
  const target = pathFromUrl(url);
  const hit = (path: string, status: number, bytes: number, kind?: string) =>
    track({
      path, status, bytes, method, kind,
      country: req.headers.get("x-vercel-ip-country") || undefined,
      referer: req.headers.get("referer") || undefined,
      ua: req.headers.get("user-agent") || undefined,
    });

  if (!target) { await hit("(inválido)", 404, 0); return htmlError("404", "Arquivo não encontrado.", 404); }
  const { path, raw } = target;

  let entry: Entry | null;
  try {
    entry = await lookup(path);
  } catch {
    await hit(path, 503, 0);
    return htmlError("503", "Armazenamento indisponível no momento. Tente novamente em instantes.", 503, { "Retry-After": "30" });
  }

  /* --- arquivo antigo em texto puro (antes da migração para o cofre) --- */
  if (!entry) {
    let legacy: Buffer | null = null;
    try { legacy = await fetchLegacy(path); } catch { /* trata como inexistente */ }
    if (!legacy) { await hit(path, 404, 0); return htmlError("404", "Arquivo não encontrado.", 404); }
    const mime = raw ? "text/plain; charset=utf-8" : sniffMimeType(legacy) || (await import("./mime")).mimeForExt(path);
    await hit(path, 200, legacy.length, kindFor(path, mime));
    return new Response(head ? null : new Uint8Array(legacy), {
      status: 200,
      headers: { "Content-Type": mime, "Content-Length": String(legacy.length), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...CORS },
    });
  }

  const name = baseName(path);
  const etagBase = etagOf(entry);
  const views = viewsFor(path, entry.kind);
  const viewParam = url.searchParams.get("view");
  const viewerNav =
    autoViewer() && !raw && !viewParam && !url.searchParams.has("download") && !url.searchParams.has("raw") &&
    req.headers.get("sec-fetch-dest") === "document" && req.headers.get("sec-fetch-mode") === "navigate" &&
    opensInViewer(path, entry.kind);

  const mode: string = viewParam ? `view-${viewParam}` : viewerNav ? "viewer" : raw ? "raw" : "file";
  const etag = `"${etagBase}${mode === "file" ? "" : "-" + mode}"`;
  const lastModified = new Date(entry.updatedAt).toUTCString();
  const common: Record<string, string> = {
    ETag: etag, "Last-Modified": lastModified, "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff", ...CORS,
    "X-Content-Views": views.join(","),
    Link: views.map((v) => `<${url.origin}/${encodePath(path)}?view=${v}>; rel="alternate"; type="${MIME_BY_VIEW[v].split(";")[0]}"; title="${v}"`).join(", "),
    ...(mode === "viewer" ? { "Cache-Control": "no-store" } : { "Cache-Control": cacheControl() }),
    ...(opensInViewer(path, entry.kind) ? { Vary: "Sec-Fetch-Dest, Sec-Fetch-Mode" } : {}),
  };

  const inm = req.headers.get("if-none-match");
  const ims = req.headers.get("if-modified-since");
  if (mode !== "viewer" && (etagMatches(inm, etag) || (!inm && ims && new Date(ims).getTime() >= Math.floor(new Date(entry.updatedAt).getTime() / 1000) * 1000))) {
    await hit(path, 304, 0, entry.kind);
    return new Response(null, { status: 304, headers: common });
  }

  try {
    /* --- visualizações alternativas --- */
    if (viewParam || viewerNav) {
      const view = (viewParam || "html") as ViewName;
      if (!views.includes(view)) {
        await hit(path, 400, 0, entry.kind);
        return json({ error: `Visualização "${viewParam}" indisponível para este arquivo.`, available: viewLinks(url, path, views) }, 400);
      }
      const res = await renderView(entry, path, name, view, url, common, head);
      await hit(path, res.status, Number(res.headers.get("content-length") || 0), entry.kind);
      return res;
    }

    /* --- bytes do arquivo (com Range) --- */
    const size = entry.size;
    const range = parseRange(req.headers.get("range"), size);
    const ifRange = req.headers.get("if-range");
    const useRange = range && range !== "invalid" && (!ifRange || ifRange === etag || ifRange === lastModified) ? range : null;
    if (range === "invalid") {
      await hit(path, 416, 0, entry.kind);
      return new Response(null, { status: 416, headers: { ...common, "Content-Range": `bytes */${size}` } });
    }
    const start = useRange ? useRange.start : 0;
    const end = useRange ? useRange.end : size - 1;
    const length = size === 0 ? 0 : end - start + 1;
    const ct = raw ? "text/plain; charset=utf-8" : entry.mime;
    const dispo = url.searchParams.has("download") ? "attachment" : isInlineMime(ct) ? "inline" : "attachment";
    const headers: Record<string, string> = {
      ...common, "Content-Type": ct, "Content-Length": String(length), "Content-Disposition": disposition(dispo, name),
      ...(useRange ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
    };
    const status = useRange ? 206 : 200;
    if (head) { await hit(path, status, 0, entry.kind); return new Response(null, { status, headers }); }
    const stream = await streamRange(entry, start, end);
    const body = tap(stream, async (bytes) => { await hit(path, status, bytes, entry.kind); });
    return new Response(body, { status, headers });
  } catch (e) {
    await hit(path, e instanceof DecryptError ? 502 : 503, 0, entry.kind);
    if (e instanceof DecryptError) return htmlError("502", "O arquivo está corrompido ou a chave de criptografia não confere.", 502);
    return htmlError("503", "Não consegui ler o arquivo agora. Tente novamente em instantes.", 503, { "Retry-After": "15" });
  }
}

async function renderView(entry: Entry, path: string, name: string, view: ViewName, url: URL, common: Record<string, string>, head: boolean): Promise<Response> {
  const respond = (body: string, type: string, extra: Record<string, string> = {}) => {
    const bytes = Buffer.byteLength(body);
    return new Response(head ? null : body, { status: 200, headers: { ...common, "Content-Type": type, "Content-Length": String(bytes), "Content-Disposition": "inline", ...extra } });
  };
  const availableViews = viewsFor(path, entry.kind);

  if (view === "meta") {
    const meta: Record<string, unknown> = {
      name, path, url: `${url.origin}/${encodePath(path)}`, extension: extOf(path), mime: entry.mime, kind: entry.kind,
      size: entry.size, etag: etagOf(entry), encrypted: true, chunks: entry.chunks,
      createdAt: entry.createdAt, updatedAt: entry.updatedAt, views: viewLinks(url, path, availableViews),
    };
    if (entry.kind === "image") {
      const info = imageInfo(await readPrefix(entry, 256 * 1024));
      if (info) meta.image = info;
    }
    if (canExtract(path, entry.mime) && entry.size <= VIEW_LIMIT) {
      try {
        const doc = extractDocument(await readAll(entry, VIEW_LIMIT), path, entry.mime);
        if (doc) meta.document = { format: doc.format, title: doc.title, ...doc.meta, sections: doc.sections.map((s) => s.title ?? null) };
      } catch { /* meta continua válido sem o resumo */ }
    }
    return respond(JSON.stringify(meta, null, 2) + "\n", MIME_BY_VIEW.meta);
  }

  let buf: Buffer;
  try { buf = await readAll(entry, VIEW_LIMIT); }
  catch (e) {
    if (e instanceof TooLargeError) return json({ error: `Arquivo grande demais para visualização (limite ${limits().largeFileThreshold >= VIEW_LIMIT ? 25 : 25} MB). Use o arquivo original.` }, 413);
    throw e;
  }

  const textual = isTextual(path, entry.mime);
  if (view === "text" && textual) return respond(decodeText(buf), MIME_BY_VIEW.text);

  let doc;
  try { doc = extractDocument(buf, path, entry.mime); }
  catch (e) { return json({ error: e instanceof ExtractError ? e.message : "Falha ao ler o arquivo." }, 422); }
  if (!doc) return json({ error: "Este tipo de arquivo não tem visualização alternativa." }, 415);

  switch (view) {
    case "text": return respond(toText(doc), MIME_BY_VIEW.text);
    case "md": return respond(toMarkdown(doc), MIME_BY_VIEW.md);
    case "json": return respond(JSON.stringify({ name, path, mime: entry.mime, ...doc }, null, 2) + "\n", MIME_BY_VIEW.json);
    case "csv": {
      const ts = tables(doc);
      if (!ts.length) return json({ error: "Este arquivo não tem tabelas." }, 415);
      const sheet = url.searchParams.get("sheet");
      const pick = sheet ? ts.find((t) => t.name === sheet) ?? ts[Number(sheet) - 1] : ts[0];
      if (!pick) return json({ error: `Planilha "${sheet}" não encontrada.`, available: ts.map((t) => t.name) }, 404);
      return respond(toCsv(pick.rows), MIME_BY_VIEW.csv);
    }
    case "html": {
      const body = textual && doc.format === "text" ? codeBody((doc.sections[0].blocks[0] as { text: string }).text) : toHtmlBody(doc);
      const links = [{ label: "Baixar", href: "?download=1" }, ...availableViews.filter((v) => v !== "html").map((v) => ({ label: v === "meta" ? "Info" : v.toUpperCase(), href: `?view=${v}` }))];
      const page = viewerPage({ title: doc.title || name, subtitle: `${name} · ${formatSize(entry.size)}`, badge: doc.format, body, links });
      return respond(page, MIME_BY_VIEW.html, { "Content-Security-Policy": VIEWER_CSP });
    }
  }
  return json({ error: "Visualização inválida." }, 400);
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}
