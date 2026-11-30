/**
 * Tipos de arquivo: mime por extensão, classificação ("kind") e quais
 * visualizações alternativas (?view=...) existem para cada tipo.
 */
import { extOf } from "./paths";

const T = "text/plain; charset=utf-8";

const MIME_MAP: Record<string, string> = {
  // Web
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8", map: "application/json; charset=utf-8",
  xml: "application/xml; charset=utf-8", svg: "image/svg+xml",
  webmanifest: "application/manifest+json", wasm: "application/wasm",
  // Documentos
  pdf: "application/pdf", txt: T, md: T, markdown: T, log: T, rtf: "application/rtf",
  csv: "text/csv; charset=utf-8", tsv: "text/tab-separated-values; charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  docm: "application/vnd.ms-word.document.macroEnabled.12",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  dotx: "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
  xltx: "application/vnd.openxmlformats-officedocument.spreadsheetml.template",
  potx: "application/vnd.openxmlformats-officedocument.presentationml.template",
  doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint",
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  epub: "application/epub+zip", ipynb: "application/x-ipynb+json",
  // Imagens
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  ico: "image/x-icon", bmp: "image/bmp", avif: "image/avif", tif: "image/tiff", tiff: "image/tiff", heic: "image/heic",
  // Áudio / vídeo
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg", m4a: "audio/mp4", flac: "audio/flac", aac: "audio/aac",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mkv: "video/x-matroska", m4v: "video/mp4",
  // Fontes
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf",
  // Compactados
  zip: "application/zip", rar: "application/vnd.rar", "7z": "application/x-7z-compressed",
  gz: "application/gzip", tgz: "application/gzip", tar: "application/x-tar", bz2: "application/x-bzip2",
  jar: "application/java-archive", apk: "application/vnd.android.package-archive",
  // Código / dados em texto
  ts: T, tsx: T, jsx: T, php: T, py: T, java: T, c: T, h: T, cpp: T, cs: T, go: T, rs: T, rb: T, kt: T, swift: T,
  sql: T, yml: T, yaml: T, toml: T, ini: T, env: T, sh: T, bat: T, ps1: T, lua: T, r: T, vue: T, svelte: T,
  scss: T, less: T, graphql: T, tex: T, srt: T, vtt: "text/vtt; charset=utf-8", ndjson: T, jsonl: T,
};

/** Conteúdo que é texto de verdade (dá pra mostrar com numeração de linhas, etc.). */
export function isTextual(path: string, mime: string): boolean {
  const ext = extOf(path);
  if (["svg", "ipynb", "jsonl", "ndjson", "json", "xml", "map"].includes(ext)) return true;
  return mime.startsWith("text/") || mime.startsWith("application/json") || mime.startsWith("application/xml");
}

export type Kind =
  | "document" | "spreadsheet" | "presentation" | "pdf" | "image" | "audio" | "video"
  | "text" | "code" | "data" | "web" | "archive" | "font" | "ebook" | "other";

const CODE = new Set("ts tsx jsx php py java c h cpp cs go rs rb kt swift sql sh bat ps1 lua r vue svelte scss less graphql js mjs css".split(" "));
const DATA = new Set("json xml yml yaml toml ini env csv tsv ndjson jsonl ipynb map".split(" "));

export function kindFor(path: string, mime?: string): Kind {
  const ext = extOf(path);
  const m = mime || MIME_MAP[ext] || "";
  if (["docx", "docm", "dotx", "doc", "odt", "rtf"].includes(ext)) return "document";
  if (["xlsx", "xlsm", "xltx", "xls", "ods"].includes(ext)) return "spreadsheet";
  if (["pptx", "potx", "ppt", "odp"].includes(ext)) return "presentation";
  if (ext === "epub") return "ebook";
  if (m.startsWith("application/pdf")) return "pdf";
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("font/")) return "font";
  if (["html", "htm"].includes(ext)) return "web";
  if (CODE.has(ext)) return "code";
  if (DATA.has(ext)) return "data";
  if (m.startsWith("text/") || ["md", "markdown", "txt", "log", "tex", "srt"].includes(ext)) return "text";
  if (/zip|rar|7z|gzip|tar|bzip|java-archive|android/.test(m)) return "archive";
  return "other";
}

export function mimeForExt(path: string): string {
  return MIME_MAP[extOf(path)] || "application/octet-stream";
}

/** Extensões de contêiner ZIP que o sniff identifica só como "application/zip". */
const ZIP_BASED = new Set("docx docm dotx xlsx xlsm xltx pptx potx odt ods odp epub jar apk".split(" "));

/** Mime final: assinatura real dos bytes > extensão > genérico. */
export function resolveMime(path: string, sniffed: string | null): string {
  const byExt = mimeForExt(path);
  if (!sniffed) return byExt;
  if (sniffed === "application/zip" && ZIP_BASED.has(extOf(path))) return byExt;
  // WAV/WebP compartilham RIFF; ext desempata arquivos de áudio MPEG-4 etc.
  if (sniffed === "video/mp4" && byExt.startsWith("audio/")) return byExt;
  return sniffed;
}

export type ViewName = "meta" | "text" | "md" | "html" | "json" | "csv";

/** Visualizações alternativas disponíveis para um arquivo (além do arquivo original). */
export function viewsFor(path: string, kind: Kind): ViewName[] {
  const ext = extOf(path);
  const base: ViewName[] = ["meta"];
  if (["docx", "docm", "dotx", "odt", "rtf", "epub", "ipynb"].includes(ext)) return [...base, "text", "md", "html", "json"];
  if (["xlsx", "xlsm", "xltx", "ods", "csv", "tsv"].includes(ext)) return [...base, "text", "md", "html", "json", "csv"];
  if (["pptx", "potx", "odp"].includes(ext)) return [...base, "text", "md", "html", "json"];
  if (["zip", "jar", "apk"].includes(ext)) return [...base, "html", "json"];
  if (["text", "code", "data", "web"].includes(kind)) return [...base, "text", "html", "json"];
  return base;
}

/** Tipos para os quais abrir a URL numa aba do navegador mostra o visualizador (em vez de baixar). */
export function opensInViewer(path: string, kind: Kind): boolean {
  const ext = extOf(path);
  return (
    ["docx", "docm", "dotx", "odt", "rtf", "epub", "ipynb", "xlsx", "xlsm", "xltx", "ods", "csv", "tsv", "pptx", "potx", "odp", "zip"].includes(ext) &&
    kind !== "other"
  );
}

export function isInlineMime(mime: string): boolean {
  return /^(text\/|image\/|audio\/|video\/|application\/(pdf|json|xml|javascript|manifest\+json|wasm))/.test(mime) ||
    mime.startsWith("font/");
}
