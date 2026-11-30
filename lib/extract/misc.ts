/** csv/tsv, texto/código, rtf, ipynb, epub, listagem de zip e metadados de imagem. */
import { ExtractError } from "./office";
import { type Block, type Cell, type Doc, type Run, type Section, MAX_COLS, MAX_ROWS, runsText } from "./model";
import { attr, descendants, is, kid, kids, local, parseXml, textOf, type XNode } from "./xml";
import { Zip } from "./zip";

export function decodeText(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const sw = Buffer.from(buf.subarray(2));
    sw.swap16();
    return new TextDecoder("utf-16le").decode(sw);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(buf);
  }
}

/* ------------------------------------------------------------------ texto */

const TEXT_CAP = 5 * 1024 * 1024;

export function parseText(buf: Buffer, ext: string): Doc {
  let text = decodeText(buf);
  let truncated = false;
  if (text.length > TEXT_CAP) { text = text.slice(0, TEXT_CAP); truncated = true; }
  return {
    format: "text", meta: { lines: text.split("\n").length, ...(ext ? { language: ext } : {}) },
    sections: [{ blocks: [{ type: "code", text, lang: ext || undefined }] }], truncated: truncated || undefined,
  };
}

/* -------------------------------------------------------------------- csv */

export function parseCsvRows(text: string, delimiter: string): { rows: Cell[][]; truncated: boolean } {
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let field = "";
  let inQ = false;
  let truncated = false;
  const n = text.length;
  const endRow = () => { row.push(field); field = ""; rows.push(row.slice(0, MAX_COLS)); row = []; };
  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"' && field === "") inQ = true;
    else if (c === delimiter) { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
      if (rows.length >= MAX_ROWS) { truncated = i < n - 1; break; }
    } else field += c;
  }
  if (!truncated && (field !== "" || row.length)) endRow();
  while (rows.length && rows[rows.length - 1].every((c) => c === "")) rows.pop();
  const w = Math.max(0, ...rows.map((r) => r.length));
  for (const r of rows) while (r.length < w) r.push("");
  return { rows, truncated };
}

export function sniffDelimiter(text: string, ext: string): string {
  if (ext === "tsv") return "\t";
  const head = text.split(/\r?\n/).slice(0, 5).join("\n");
  const count = (d: string) => { let q = false, k = 0; for (const c of head) { if (c === '"') q = !q; else if (!q && c === d) k++; } return k; };
  return [",", ";", "\t", "|"].map((d) => [d, count(d)] as const).sort((a, b) => b[1] - a[1])[0][1] > 0
    ? [",", ";", "\t", "|"].map((d) => [d, count(d)] as const).sort((a, b) => b[1] - a[1])[0][0]
    : ",";
}

export function parseCsv(buf: Buffer, ext: string): Doc {
  const text = decodeText(buf);
  const delimiter = sniffDelimiter(text, ext);
  const { rows, truncated } = parseCsvRows(text, delimiter);
  return {
    format: ext === "tsv" ? "tsv" : "csv",
    meta: { rows: rows.length, cols: rows[0]?.length ?? 0, delimiter: delimiter === "\t" ? "\\t" : delimiter },
    sections: [{ kind: "sheet", blocks: rows.length ? [{ type: "table", rows, header: true }] : [] }],
    truncated: truncated || undefined,
  };
}

/* -------------------------------------------------------------------- rtf */

const RTF_SKIP = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "header", "footer", "headerl", "headerr", "headerf", "footerl", "footerr", "footerf", "themedata", "colorschememapping", "datastore", "latentstyles", "listtable", "listoverridetable", "rsidtbl", "generator", "object", "fldinst"]);
const RTF_CHARS: Record<string, string> = { endash: "–", emdash: "—", bullet: "•", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", tab: "\t", line: "\n", par: "\n", page: "\n", sect: "\n" };

export function rtfToText(src: string): string {
  const win = new TextDecoder("windows-1252");
  const stack: { skip: boolean; uc: number }[] = [];
  let skip = false, uc = 1, out = "", i = 0, skipChars = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "{") {
      stack.push({ skip, uc });
      i++;
      if (src.startsWith("\\*", i)) skip = true;
    } else if (c === "}") {
      const s = stack.pop();
      if (s) { skip = s.skip; uc = s.uc; }
      i++;
    } else if (c === "\\") {
      const nx = src[i + 1];
      if (nx === "\\" || nx === "{" || nx === "}") { if (!skip && !skipChars) out += nx; i += 2; }
      else if (nx === "'") {
        const hex = src.slice(i + 2, i + 4);
        if (!skip && !skipChars) out += win.decode(Uint8Array.of(parseInt(hex, 16) || 63));
        else if (skipChars) skipChars--;
        i += 4;
      } else if (nx === "~") { if (!skip) out += "\u00a0"; i += 2; }
      else if (nx === "_" || nx === "-") { if (!skip) out += nx === "_" ? "-" : ""; i += 2; }
      else if (nx && /[a-zA-Z]/.test(nx)) {
        const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(src.slice(i, i + 40))!;
        const word = m[1], param = m[2] !== undefined ? Number(m[2]) : undefined;
        i += m[0].length;
        if (RTF_SKIP.has(word)) skip = true;
        else if (word === "uc" && param !== undefined) uc = param;
        else if (word === "u" && param !== undefined) {
          if (!skip) out += String.fromCharCode(param < 0 ? param + 65536 : param);
          skipChars = uc;
        } else if (!skip && word in RTF_CHARS) out += RTF_CHARS[word];
      } else i += 2;
    } else if (c === "\r" || c === "\n") i++;
    else {
      if (skipChars) skipChars--;
      else if (!skip) out += c;
      i++;
    }
  }
  return out;
}

export function parseRtf(buf: Buffer): Doc {
  const text = rtfToText(buf.toString("latin1"));
  const blocks: Block[] = text.split(/\n+/).map((s) => s.trim()).filter(Boolean).map((s) => ({ type: "paragraph", runs: [{ text: s }] }));
  return { format: "rtf", meta: {}, sections: [{ blocks }] };
}

/* ------------------------------------------------------------------ ipynb */

const joinSrc = (s: unknown) => (Array.isArray(s) ? s.join("") : String(s ?? ""));

export function parseIpynb(buf: Buffer): Doc {
  let nb: any;
  try { nb = JSON.parse(decodeText(buf)); } catch { throw new ExtractError("JSON do notebook inválido."); }
  const lang = nb?.metadata?.language_info?.name || nb?.metadata?.kernelspec?.language || "python";
  const blocks: Block[] = [];
  let code = 0;
  for (const cell of nb?.cells ?? []) {
    const src = joinSrc(cell.source);
    if (cell.cell_type === "markdown") {
      for (const part of src.split(/\n{2,}/)) {
        const m = /^(#{1,6})\s+([\s\S]*)$/.exec(part.trim());
        if (m) blocks.push({ type: "heading", level: m[1].length, runs: [{ text: m[2].trim() }] });
        else if (part.trim()) blocks.push({ type: "paragraph", runs: [{ text: part.trim() }] });
      }
    } else if (cell.cell_type === "code") {
      code++;
      if (src.trim()) blocks.push({ type: "code", text: src, lang });
      for (const o of cell.outputs ?? []) {
        const t = o.output_type === "stream" ? joinSrc(o.text) : joinSrc(o.data?.["text/plain"] ?? o.evalue ?? "");
        if (t.trim()) blocks.push({ type: "code", text: t.slice(0, 20000), lang: "output" });
      }
    }
  }
  return { format: "ipynb", meta: { language: lang, cells: (nb?.cells ?? []).length, codeCells: code }, sections: [{ blocks }] };
}

/* ------------------------------------------------------------------- epub */

function htmlBlocks(n: XNode, out: Block[]) {
  for (const c of kids(n)) {
    const l = local(c.name).toLowerCase();
    if (/^h[1-6]$/.test(l)) { const t = textOf(c).replace(/\s+/g, " ").trim(); if (t) out.push({ type: "heading", level: Number(l[1]), runs: [{ text: t }] }); }
    else if (l === "p" || l === "blockquote" || l === "figcaption") { const t = textOf(c).replace(/\s+/g, " ").trim(); if (t) out.push({ type: "paragraph", runs: [{ text: t }] }); }
    else if (l === "ul" || l === "ol") out.push({ type: "list", ordered: l === "ol", items: descendants(c, "li").map((li) => [{ text: textOf(li).replace(/\s+/g, " ").trim() } as Run]) });
    else if (l === "pre") out.push({ type: "code", text: textOf(c) });
    else if (l === "table") { const rows = descendants(c, "tr").map((tr) => kids(tr).map((td) => textOf(td).replace(/\s+/g, " ").trim())); if (rows.length) out.push({ type: "table", rows, header: true }); }
    else if (l === "script" || l === "style" || l === "svg" || l === "img") continue;
    else htmlBlocks(c, out);
  }
}

export function parseEpub(zip: Zip): Doc {
  const container = zip.text("META-INF/container.xml");
  if (!container) throw new ExtractError("container.xml não encontrado: não parece um .epub válido.");
  const opfPath = attr(descendants(parseXml(container), "rootfile")[0], "full-path");
  const opf = opfPath && zip.text(opfPath);
  if (!opf) throw new ExtractError("Pacote OPF não encontrado.");
  const root = parseXml(opf);
  const base = opfPath!.includes("/") ? opfPath!.slice(0, opfPath!.lastIndexOf("/") + 1) : "";
  const manifest = new Map<string, string>();
  for (const it of descendants(root, "item")) manifest.set(it.attrs.id, it.attrs.href);
  const meta: Record<string, unknown> = {};
  for (const k of ["title", "creator", "language", "publisher", "date"]) {
    const v = descendants(root, k)[0];
    if (v && textOf(v).trim()) meta[k === "creator" ? "author" : k] = textOf(v).trim();
  }
  const sections: Section[] = [];
  for (const ref of descendants(root, "itemref").slice(0, 300)) {
    const href = manifest.get(ref.attrs.idref);
    if (!href) continue;
    const t = zip.text(decodeURIComponent((base + href).replace(/#.*$/, "")));
    if (!t) continue;
    let blocks: Block[] = [];
    try {
      const body = descendants(parseXml(t), "body")[0];
      if (body) htmlBlocks(body, blocks);
    } catch {
      blocks = t.replace(/<[^>]+>/g, " ").split(/\n{2,}/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean).map((s) => ({ type: "paragraph", runs: [{ text: s }] }) as Block);
    }
    if (!blocks.length) continue;
    const h = blocks.find((b) => b.type === "heading") as Extract<Block, { type: "heading" }> | undefined;
    sections.push({ title: h ? runsText(h.runs) : `Capítulo ${sections.length + 1}`, kind: "chapter", blocks });
  }
  return { format: "epub", title: meta.title as string | undefined, meta: { ...meta, chapters: sections.length }, sections };
}

/* -------------------------------------------------------------------- zip */

export function parseZipListing(zip: Zip): Doc {
  const rows: Cell[][] = [["Nome", "Tamanho", "Compactado", "Modificado"]];
  let total = 0;
  for (const e of zip.entries) {
    if (rows.length > MAX_ROWS) break;
    rows.push([e.name, e.isDir ? null : e.size, e.isDir ? null : e.compressedSize, e.modified ? e.modified.toISOString().slice(0, 19).replace("T", " ") : null]);
    total += e.size;
  }
  return {
    format: "zip", meta: { entries: zip.entries.length, uncompressedBytes: total },
    sections: [{ kind: "sheet", title: "Conteúdo", blocks: [{ type: "table", rows, header: true }] }],
    truncated: zip.entries.length > MAX_ROWS || undefined,
  };
}

/* ---------------------------------------------------------------- imagens */

export type ImageInfo = { width: number; height: number; format: string };

export function imageInfo(b: Buffer): ImageInfo | null {
  try {
    if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { format: "png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (b.length > 10 && b.toString("latin1", 0, 3) === "GIF") return { format: "gif", width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) {
      let p = 2;
      while (p + 9 < b.length) {
        if (b[p] !== 0xff) { p++; continue; }
        const m = b[p + 1];
        if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { format: "jpeg", height: b.readUInt16BE(p + 5), width: b.readUInt16BE(p + 7) };
        p += 2 + b.readUInt16BE(p + 2);
      }
      return null;
    }
    if (b.length > 30 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") {
      const t = b.toString("latin1", 12, 16);
      if (t === "VP8X") return { format: "webp", width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      if (t === "VP8 ") return { format: "webp", width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      if (t === "VP8L") { const v = b.readUInt32LE(21); return { format: "webp", width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }; }
    }
  } catch { /* ignora */ }
  return null;
}

export { is, kid };
