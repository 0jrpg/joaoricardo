/**
 * Modelo comum de documento. Todo formato (docx, xlsx, pptx, csv...) vira este
 * mesmo JSON, então um agent só precisa entender um esquema — e daqui saem
 * texto, Markdown, HTML e CSV.
 */

export type Cell = string | number | boolean | null;
export type Run = { text: string; b?: boolean; i?: boolean; u?: boolean; code?: boolean; href?: string };

export type Block =
  | { type: "heading"; level: number; runs: Run[] }
  | { type: "paragraph"; runs: Run[] }
  | { type: "list"; ordered: boolean; items: Run[][] }
  | { type: "table"; rows: Cell[][]; header?: boolean }
  | { type: "code"; text: string; lang?: string }
  | { type: "rule" };

export type Section = {
  title?: string;
  kind?: "sheet" | "slide" | "chapter" | "page" | "cell";
  blocks: Block[];
  notes?: string;
  meta?: Record<string, unknown>;
};

export type Doc = {
  format: string;
  title?: string;
  meta: Record<string, unknown>;
  sections: Section[];
  truncated?: boolean;
  warnings?: string[];
};

export const MAX_ROWS = 10000;
export const MAX_COLS = 256;

export const run = (text: string, extra: Partial<Run> = {}): Run => ({ text, ...extra });
export const para = (text: string): Block => ({ type: "paragraph", runs: [{ text }] });
export const runsText = (r: Run[]) => r.map((x) => x.text).join("");
const cellStr = (c: Cell) => (c === null || c === undefined ? "" : String(c));

/* ------------------------------------------------------------------ texto */

function blockText(b: Block): string {
  switch (b.type) {
    case "heading":
    case "paragraph": return runsText(b.runs);
    case "list": return b.items.map((it, i) => `${b.ordered ? `${i + 1}.` : "-"} ${runsText(it)}`).join("\n");
    case "table": return b.rows.map((r) => r.map(cellStr).join("\t")).join("\n");
    case "code": return b.text;
    case "rule": return "---";
  }
}

export function toText(doc: Doc): string {
  const out: string[] = [];
  const multi = doc.sections.length > 1 || doc.sections.some((s) => s.kind && s.kind !== "page");
  doc.sections.forEach((s, i) => {
    if (multi && (s.title || s.kind)) out.push(`=== ${s.title || `${s.kind} ${i + 1}`} ===`);
    for (const b of s.blocks) out.push(blockText(b));
    if (s.notes) out.push(`[Notas] ${s.notes}`);
  });
  if (doc.truncated) out.push("[conteúdo truncado: arquivo grande demais para visualizar por inteiro]");
  return out.join("\n\n").trim() + "\n";
}

/* --------------------------------------------------------------- markdown */

const mdEsc = (s: string) => s.replace(/([\\`*_{}\[\]<>|])/g, "\\$1");
function runMd(r: Run): string {
  if (!r.text) return "";
  let t = r.code ? "`" + r.text.replace(/`/g, "'") + "`" : mdEsc(r.text).replace(/\n/g, "  \n");
  if (!r.code) {
    const lead = /^\s*/.exec(t)![0], trail = /\s*$/.exec(t)![0];
    const core = t.trim();
    if (core) {
      let w = core;
      if (r.b) w = `**${w}**`;
      if (r.i) w = `*${w}*`;
      t = lead + w + trail;
    }
  }
  return r.href ? `[${t}](${r.href})` : t;
}
const runsMd = (rs: Run[]) => rs.map(runMd).join("");

function blockMd(b: Block): string {
  switch (b.type) {
    case "heading": return `${"#".repeat(Math.min(6, Math.max(1, b.level)))} ${runsMd(b.runs)}`;
    case "paragraph": return runsMd(b.runs);
    case "list": return b.items.map((it, i) => `${b.ordered ? `${i + 1}.` : "-"} ${runsMd(it)}`).join("\n");
    case "table": {
      if (!b.rows.length) return "";
      const width = Math.max(...b.rows.map((r) => r.length), 1);
      const row = (r: Cell[]) => "| " + Array.from({ length: width }, (_, i) => mdEsc(cellStr(r[i] ?? null)).replace(/\r?\n/g, "<br>")).join(" | ") + " |";
      return [row(b.rows[0]), "| " + Array(width).fill("---").join(" | ") + " |", ...b.rows.slice(1).map(row)].join("\n");
    }
    case "code": return "```" + (b.lang || "") + "\n" + b.text.replace(/```/g, "'''") + "\n```";
    case "rule": return "---";
  }
}

export function toMarkdown(doc: Doc): string {
  const out: string[] = [];
  const multi = doc.sections.length > 1 || doc.sections.some((s) => s.kind && s.kind !== "page");
  if (doc.title && !doc.sections.some((s) => s.blocks[0]?.type === "heading")) out.push(`# ${mdEsc(doc.title)}`);
  doc.sections.forEach((s, i) => {
    if (multi && (s.title || s.kind)) out.push(`## ${mdEsc(s.title || `${s.kind} ${i + 1}`)}`);
    for (const b of s.blocks) out.push(blockMd(b));
    if (s.notes) out.push(`> **Notas:** ${mdEsc(s.notes).replace(/\n/g, "\n> ")}`);
  });
  if (doc.truncated) out.push("_[conteúdo truncado: arquivo grande demais para visualizar por inteiro]_");
  return out.filter((x) => x !== "").join("\n\n").trim() + "\n";
}

/* ------------------------------------------------------------------- html */

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const safeHref = (h: string) => (/^(https?:|mailto:|tel:|#)/i.test(h.trim()) ? h.trim() : "");

function runHtml(r: Run): string {
  let t = esc(r.text).replace(/\n/g, "<br>").replace(/\t/g, "&emsp;");
  if (r.code) t = `<code>${t}</code>`;
  if (r.b) t = `<strong>${t}</strong>`;
  if (r.i) t = `<em>${t}</em>`;
  if (r.u) t = `<u>${t}</u>`;
  const href = r.href ? safeHref(r.href) : "";
  return href ? `<a href="${esc(href)}" rel="noopener noreferrer nofollow">${t}</a>` : t;
}
const runsHtml = (rs: Run[]) => rs.map(runHtml).join("");

function blockHtml(b: Block): string {
  switch (b.type) {
    case "heading": { const l = Math.min(6, Math.max(1, b.level)); return `<h${l}>${runsHtml(b.runs)}</h${l}>`; }
    case "paragraph": { const h = runsHtml(b.runs); return h ? `<p>${h}</p>` : ""; }
    case "list": { const tag = b.ordered ? "ol" : "ul"; return `<${tag}>${b.items.map((it) => `<li>${runsHtml(it)}</li>`).join("")}</${tag}>`; }
    case "table": {
      if (!b.rows.length) return "";
      const cells = (r: Cell[], tag: string) => `<tr>${r.map((c) => `<${tag}>${esc(cellStr(c)).replace(/\n/g, "<br>")}</${tag}>`).join("")}</tr>`;
      const head = b.header ? `<thead>${cells(b.rows[0], "th")}</thead>` : "";
      const body = (b.header ? b.rows.slice(1) : b.rows).map((r) => cells(r, "td")).join("");
      return `<div class="tablewrap"><table>${head}<tbody>${body}</tbody></table></div>`;
    }
    case "code": return `<pre><code>${esc(b.text)}</code></pre>`;
    case "rule": return "<hr>";
  }
}

/** Corpo HTML semântico (sem <html>/<head>) — o visualizador embrulha isso. */
export function toHtmlBody(doc: Doc): string {
  const multi = doc.sections.length > 1 || doc.sections.some((s) => s.kind && s.kind !== "page");
  const parts = doc.sections.map((s, i) => {
    const head = multi && (s.title || s.kind) ? `<h2 class="section-title">${esc(s.title || `${s.kind} ${i + 1}`)}</h2>` : "";
    const notes = s.notes ? `<aside class="notes"><strong>Notas</strong><p>${esc(s.notes).replace(/\n/g, "<br>")}</p></aside>` : "";
    return `<section data-kind="${esc(s.kind || "page")}">${head}${s.blocks.map(blockHtml).join("\n")}${notes}</section>`;
  });
  if (doc.truncated) parts.push(`<p class="warn">Conteúdo truncado: arquivo grande demais para visualizar por inteiro.</p>`);
  return parts.join("\n");
}

/* -------------------------------------------------------------------- csv */

export function toCsv(rows: Cell[][], delimiter = ","): string {
  const q = (c: Cell) => {
    const s = cellStr(c);
    return /[",\n\r]/.test(s) || s.includes(delimiter) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(q).join(delimiter)).join("\n") + "\n";
}

/** Primeira tabela de cada seção (usada por ?view=csv e ?sheet=). */
export function tables(doc: Doc): { name: string; rows: Cell[][] }[] {
  const out: { name: string; rows: Cell[][] }[] = [];
  doc.sections.forEach((s, i) => {
    const t = s.blocks.find((b) => b.type === "table") as Extract<Block, { type: "table" }> | undefined;
    if (t) out.push({ name: s.title || `Tabela ${i + 1}`, rows: t.rows });
  });
  return out;
}
