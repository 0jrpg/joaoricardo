/** docx / xlsx / pptx / OpenDocument -> Doc */
import { type Block, type Cell, type Doc, type Run, type Section, MAX_COLS, MAX_ROWS, runsText } from "./model";
import { attr, descendants, is, kid, kids, local, parseXml, textOf, type XNode } from "./xml";
import { Zip } from "./zip";

export class ExtractError extends Error {}

function xml(zip: Zip, name: string): XNode | null {
  const t = zip.text(name);
  return t === null ? null : parseXml(t);
}

function resolve(baseDir: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = (baseDir ? baseDir.split("/") : []).concat(target.split("/"));
  const out: string[] = [];
  for (const p of parts) { if (p === "..") out.pop(); else if (p && p !== ".") out.push(p); }
  return out.join("/");
}

function rels(zip: Zip, name: string): Map<string, { target: string; type: string; external: boolean }> {
  const m = new Map<string, { target: string; type: string; external: boolean }>();
  const root = xml(zip, name);
  if (!root) return m;
  for (const r of descendants(root, "Relationship")) {
    m.set(r.attrs.Id, { target: r.attrs.Target, type: r.attrs.Type || "", external: r.attrs.TargetMode === "External" });
  }
  return m;
}

function coreProps(zip: Zip): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const core = xml(zip, "docProps/core.xml");
  if (core) {
    for (const n of descendants(core, "title")) if (textOf(n).trim()) out.title = textOf(n).trim();
    for (const n of descendants(core, "creator")) if (textOf(n).trim()) out.author = textOf(n).trim();
    for (const n of descendants(core, "created")) out.created = textOf(n).trim();
    for (const n of descendants(core, "modified")) out.modified = textOf(n).trim();
  }
  return out;
}

/** Junta runs vizinhos com a mesma formatação (o Word fragmenta o texto à vontade). */
function mergeRuns(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const p = out[out.length - 1];
    if (p && !!p.b === !!r.b && !!p.i === !!r.i && !!p.u === !!r.u && !!p.code === !!r.code && p.href === r.href) p.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

/** Agrupa itens de lista consecutivos em blocos "list". */
function pushListItem(blocks: Block[], ordered: boolean, item: Run[]) {
  const last = blocks[blocks.length - 1];
  if (last && last.type === "list" && last.ordered === ordered) last.items.push(item);
  else blocks.push({ type: "list", ordered, items: [item] });
}

/* ------------------------------------------------------------------- DOCX */

const onoff = (n: XNode | undefined) => !!n && !["0", "false", "off"].includes((attr(n, "val") ?? "1").toLowerCase());

export function parseDocx(zip: Zip): Doc {
  const root = xml(zip, "word/document.xml");
  const body = root && kid(kid(root, "document"), "body");
  if (!body) throw new ExtractError("document.xml não encontrado: não parece um .docx válido.");

  // estilos: id -> { nome, nível de outline, numeração }
  type Style = { name: string; basedOn?: string; outline?: number; numId?: string; ilvl?: number };
  const styles = new Map<string, Style>();
  const st = xml(zip, "word/styles.xml");
  if (st) {
    for (const s of descendants(st, "style")) {
      const id = attr(s, "styleId");
      if (!id) continue;
      const ppr = kid(s, "pPr");
      const numPr = kid(ppr, "numPr");
      const ol = attr(kid(ppr, "outlineLvl"), "val");
      styles.set(id, {
        name: attr(kid(s, "name"), "val") ?? id,
        basedOn: attr(kid(s, "basedOn"), "val"),
        outline: ol !== undefined ? Number(ol) : undefined,
        numId: attr(kid(numPr, "numId"), "val"),
        ilvl: attr(kid(numPr, "ilvl"), "val") !== undefined ? Number(attr(kid(numPr, "ilvl"), "val")) : undefined,
      });
    }
  }
  const styleInfo = (id: string | undefined) => {
    let level = 0;
    let numId: string | undefined;
    let ilvl: number | undefined;
    for (let cur = id, depth = 0; cur && depth < 6; depth++) {
      const s = styles.get(cur);
      if (!s) break;
      const m = /^(?:heading|título|titulo)\s*(\d)$/i.exec(s.name.trim());
      if (!level) level = m ? Number(m[1]) : /^title$/i.test(s.name) ? 1 : /^subtitle$/i.test(s.name) ? 2 : s.outline !== undefined && s.outline < 9 ? s.outline + 1 : 0;
      numId ??= s.numId;
      ilvl ??= s.ilvl;
      cur = s.basedOn;
    }
    return { level, numId, ilvl };
  };

  // numeração: numId -> ordenada?
  const abstractFmt = new Map<string, Map<number, string>>();
  const numToAbstract = new Map<string, string>();
  const nm = xml(zip, "word/numbering.xml");
  if (nm) {
    for (const a of descendants(nm, "abstractNum")) {
      const lv = new Map<number, string>();
      for (const l of kids(a, "lvl")) lv.set(Number(attr(l, "ilvl") ?? 0), attr(kid(l, "numFmt"), "val") ?? "decimal");
      abstractFmt.set(attr(a, "abstractNumId") ?? "", lv);
    }
    for (const n of kids(kid(nm, "numbering") ?? nm, "num")) numToAbstract.set(attr(n, "numId") ?? "", attr(kid(n, "abstractNumId"), "val") ?? "");
  }
  const isOrdered = (numId: string, ilvl: number) => {
    const fmt = abstractFmt.get(numToAbstract.get(numId) ?? "")?.get(ilvl) ?? "bullet";
    return fmt !== "bullet" && fmt !== "none";
  };

  const rl = rels(zip, "word/_rels/document.xml.rels");
  let images = 0;

  const runsOf = (node: XNode, href?: string, acc: Run[] = []): Run[] => {
    for (const c of node.children) {
      if (c.name === "#text") continue;
      const n = local(c.name);
      if (n === "pPr" || n === "del" || n === "moveFrom" || n === "instrText") continue;
      if (n === "r") {
        const rpr = kid(c, "rPr");
        let text = "";
        for (const x of c.children) {
          const xn = local(x.name);
          if (xn === "t") text += textOf(x);
          else if (xn === "tab") text += "\t";
          else if (xn === "br" || xn === "cr") text += "\n";
          else if (xn === "noBreakHyphen") text += "-";
          else if (xn === "drawing" || xn === "pict") images++;
        }
        const u = kid(rpr, "u");
        acc.push({
          text, href,
          b: onoff(kid(rpr, "b")) || undefined,
          i: onoff(kid(rpr, "i")) || undefined,
          u: (u && attr(u, "val") !== "none") || undefined,
        });
      } else if (n === "hyperlink") {
        const rid = Object.entries(c.attrs).find(([k]) => local(k) === "id")?.[1];
        const target = rid ? rl.get(rid)?.target : attr(c, "anchor") ? "#" + attr(c, "anchor") : undefined;
        runsOf(c, target, acc);
      } else {
        runsOf(c, href, acc);
      }
    }
    return acc;
  };

  const blocks: Block[] = [];
  const addParagraph = (p: XNode) => {
    const ppr = kid(p, "pPr");
    const style = styleInfo(attr(kid(ppr, "pStyle"), "val"));
    const runs = mergeRuns(runsOf(p));
    if (!runsText(runs).trim()) return;
    const numPr = kid(ppr, "numPr");
    const numId = attr(kid(numPr, "numId"), "val") ?? style.numId;
    const ilvl = Number(attr(kid(numPr, "ilvl"), "val") ?? style.ilvl ?? 0);
    const ol = attr(kid(ppr, "outlineLvl"), "val");
    const level = style.level || (ol !== undefined && Number(ol) < 9 ? Number(ol) + 1 : 0);
    if (level) blocks.push({ type: "heading", level, runs: runs.map((r) => ({ ...r, b: undefined })) });
    else if (numId && numId !== "0") pushListItem(blocks, isOrdered(numId, ilvl), runs);
    else blocks.push({ type: "paragraph", runs });
  };

  const addTable = (tbl: XNode) => {
    const rows: Cell[][] = [];
    let header = false;
    for (const tr of kids(tbl, "tr")) {
      if (rows.length === 0 && kid(kid(tr, "trPr"), "tblHeader")) header = true;
      const row: Cell[] = [];
      for (const tc of kids(tr, "tc")) {
        const parts: string[] = [];
        const collect = (n: XNode) => {
          for (const c of kids(n)) {
            if (is(c, "p")) parts.push(runsText(runsOf(c)));
            else if (is(c, "tbl")) for (const r of descendants(c, "tr")) parts.push(descendants(r, "tc").map((x) => textOf(x).trim()).join(" | "));
            else if (is(c, "sdt")) collect(kid(c, "sdtContent") ?? c);
          }
        };
        collect(tc);
        row.push(parts.filter((x) => x.trim() !== "").join("\n"));
        const span = Number(attr(kid(kid(tc, "tcPr"), "gridSpan"), "val") ?? 1);
        for (let k = 1; k < span && k < 64; k++) row.push("");
      }
      rows.push(row);
      if (rows.length >= MAX_ROWS) break;
    }
    if (rows.length) blocks.push({ type: "table", rows, header });
  };

  const walk = (n: XNode) => {
    for (const c of kids(n)) {
      if (is(c, "p")) addParagraph(c);
      else if (is(c, "tbl")) addTable(c);
      else if (is(c, "sdt")) walk(kid(c, "sdtContent") ?? c);
      else if (is(c, "customXml") || is(c, "ins")) walk(c);
    }
  };
  walk(body);

  const meta = coreProps(zip);
  const app = xml(zip, "docProps/app.xml");
  if (app) {
    for (const k of ["Pages", "Words", "Characters"]) {
      const v = descendants(app, k)[0];
      if (v && Number(textOf(v)) > 0) meta[k.toLowerCase()] = Number(textOf(v));
    }
  }
  if (images) meta.images = images;
  const firstHeading = blocks.find((b) => b.type === "heading") as Extract<Block, { type: "heading" }> | undefined;
  const title = (meta.title as string | undefined) || (firstHeading && runsText(firstHeading.runs)) || undefined;
  return { format: "docx", title, meta, sections: [{ blocks }] };
}

/* ------------------------------------------------------------------- XLSX */

const BUILTIN_DATE_FMT = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

function looksLikeDateFormat(code: string): boolean {
  const c = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[ymdhs]/i.test(c) && !/^general$/i.test(c.trim());
}

function serialToDate(v: number, date1904: boolean): string {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const d = new Date(epoch + Math.round(v * 86400000));
  const iso = d.toISOString();
  if (v < 1 && v >= 0) return iso.slice(11, 19);
  return Number.isInteger(v) ? iso.slice(0, 10) : iso.slice(0, 10) + " " + iso.slice(11, 19);
}

function colIndex(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

export function parseXlsx(zip: Zip): Doc {
  const wb = xml(zip, "xl/workbook.xml");
  if (!wb) throw new ExtractError("workbook.xml não encontrado: não parece um .xlsx válido.");
  const date1904 = attr(descendants(wb, "workbookPr")[0], "date1904") === "1";

  const shared: string[] = [];
  const ss = xml(zip, "xl/sharedStrings.xml");
  if (ss) {
    for (const si of descendants(ss, "si")) {
      const t = kid(si, "t");
      shared.push(t ? textOf(t) : kids(si, "r").map((r) => textOf(kid(r, "t") ?? r)).join(""));
    }
  }

  // estilos -> quais índices de xf são datas
  const dateXf: boolean[] = [];
  const sty = xml(zip, "xl/styles.xml");
  if (sty) {
    const custom = new Map<number, string>();
    for (const nf of descendants(sty, "numFmt")) custom.set(Number(nf.attrs.numFmtId), nf.attrs.formatCode ?? "");
    const xfs = kid(sty.children.find((c) => is(c, "styleSheet")), "cellXfs");
    for (const xf of kids(xfs, "xf")) {
      const id = Number(xf.attrs.numFmtId ?? 0);
      dateXf.push(BUILTIN_DATE_FMT.has(id) || (custom.has(id) && looksLikeDateFormat(custom.get(id)!)));
    }
  }

  const wrels = rels(zip, "xl/_rels/workbook.xml.rels");
  const sections: Section[] = [];
  let truncated = false;
  const sheets = descendants(wb, "sheet");
  for (const sh of sheets) {
    const name = sh.attrs.name ?? `Planilha ${sections.length + 1}`;
    const rid = Object.entries(sh.attrs).find(([k]) => local(k) === "id")?.[1];
    const target = rid ? wrels.get(rid)?.target : undefined;
    const file = target ? resolve("xl", target) : `xl/worksheets/sheet${sections.length + 1}.xml`;
    const sx = xml(zip, file);
    if (!sx) continue;
    const data = descendants(sx, "sheetData")[0];
    const rows: Cell[][] = [];
    let maxRow = 0, maxCol = 0, sheetTrunc = false, lastRow = -1;
    for (const row of kids(data, "row")) {
      const idx = row.attrs.r ? Number(row.attrs.r) - 1 : lastRow + 1;
      lastRow = idx;
      maxRow = Math.max(maxRow, idx + 1);
      if (idx >= MAX_ROWS) { sheetTrunc = true; continue; }
      const out: Cell[] = [];
      let lastCol = -1;
      for (const c of kids(row, "c")) {
        const ci = c.attrs.r ? colIndex(c.attrs.r) : lastCol + 1;
        lastCol = ci;
        if (ci >= MAX_COLS) { sheetTrunc = true; continue; }
        const t = c.attrs.t;
        const v = kid(c, "v");
        const vt = v ? textOf(v) : "";
        let val: Cell = null;
        if (t === "s") val = shared[Number(vt)] ?? "";
        else if (t === "inlineStr") val = textOf(kid(c, "is") ?? c);
        else if (t === "str" || t === "e" || t === "d") val = vt;
        else if (t === "b") val = vt === "1";
        else if (v && vt !== "") {
          const num = Number(vt);
          val = Number.isFinite(num) ? (dateXf[Number(c.attrs.s ?? -1)] && num >= 0 ? serialToDate(num, date1904) : num) : vt;
        } else {
          const f = kid(c, "f");
          if (f && textOf(f)) val = "=" + textOf(f);
        }
        if (val === "") val = null;
        while (out.length < ci) out.push(null);
        out[ci] = val;
        maxCol = Math.max(maxCol, ci + 1);
      }
      while (rows.length < idx) rows.push([]);
      rows[idx] = out;
    }
    while (rows.length && rows[rows.length - 1].every((c) => c === null)) rows.pop();
    for (const r of rows) while (r.length < maxCol && r.length < MAX_COLS) r.push(null);
    if (sheetTrunc) truncated = true;
    sections.push({
      title: name, kind: "sheet",
      blocks: rows.length ? [{ type: "table", rows, header: true }] : [],
      meta: { rows: rows.length, cols: Math.min(maxCol, MAX_COLS), ...(sh.attrs.state && sh.attrs.state !== "visible" ? { state: sh.attrs.state } : {}), ...(sheetTrunc ? { totalRows: maxRow, truncated: true } : {}) },
    });
  }
  const meta: Record<string, unknown> = { ...coreProps(zip), sheets: sections.length };
  return { format: "xlsx", title: meta.title as string | undefined, meta, sections, truncated: truncated || undefined };
}

/* ------------------------------------------------------------------- PPTX */

export function parsePptx(zip: Zip): Doc {
  const pres = xml(zip, "ppt/presentation.xml");
  if (!pres) throw new ExtractError("presentation.xml não encontrado: não parece um .pptx válido.");
  const prels = rels(zip, "ppt/_rels/presentation.xml.rels");
  let files: string[] = [];
  for (const id of descendants(pres, "sldId")) {
    const rid = Object.entries(id.attrs).find(([k]) => local(k) === "id" && k.includes(":"))?.[1];
    const t = rid ? prels.get(rid)?.target : undefined;
    if (t) files.push(resolve("ppt", t));
  }
  if (!files.length) {
    files = zip.entries.map((e) => e.name).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.replace(/\D/g, "")) - parseInt(b.replace(/\D/g, "")));
  }

  const paragraphs = (tx: XNode): { runs: Run[]; list: boolean }[] => {
    const out: { runs: Run[]; list: boolean }[] = [];
    for (const p of kids(tx, "p")) {
      const runs: Run[] = [];
      const ppr = kid(p, "pPr");
      for (const c of kids(p)) {
        if (is(c, "r") || is(c, "fld")) {
          const rpr = kid(c, "rPr");
          runs.push({ text: textOf(kid(c, "t") ?? c), b: rpr?.attrs.b === "1" || undefined, i: rpr?.attrs.i === "1" || undefined });
        } else if (is(c, "br")) runs.push({ text: "\n" });
      }
      const merged = mergeRuns(runs);
      if (!runsText(merged).trim()) continue;
      out.push({ runs: merged, list: !!(kid(ppr, "buChar") || kid(ppr, "buAutoNum")) || Number(ppr?.attrs.lvl ?? 0) > 0 });
    }
    return out;
  };

  const sections: Section[] = [];
  files.forEach((file, idx) => {
    const sx = xml(zip, file);
    if (!sx) return;
    const blocks: Block[] = [];
    let title: string | undefined;
    const handleShape = (sp: XNode) => {
      const ph = descendants(sp, "ph")[0];
      const type = ph?.attrs.type;
      if (type && ["sldNum", "dt", "ftr", "hdr"].includes(type)) return;
      const tx = kid(sp, "txBody");
      if (!tx) return;
      const ps = paragraphs(tx);
      if (type === "title" || type === "ctrTitle") {
        title ??= ps.map((p) => runsText(p.runs)).join(" ").trim();
        return;
      }
      for (const p of ps) (p.list ? pushListItem(blocks, false, p.runs) : blocks.push({ type: "paragraph", runs: p.runs }));
    };
    const walk = (n: XNode) => {
      for (const c of kids(n)) {
        if (is(c, "sp")) handleShape(c);
        else if (is(c, "grpSp")) walk(c);
        else if (is(c, "graphicFrame")) {
          for (const tbl of descendants(c, "tbl")) {
            const rows = kids(tbl, "tr").map((tr) => kids(tr, "tc").map((tc) => textOf(tc).trim()));
            if (rows.length) blocks.push({ type: "table", rows, header: true });
          }
        }
      }
    };
    walk(descendants(sx, "spTree")[0] ?? sx);

    // notas do apresentador
    let notes: string | undefined;
    const srel = rels(zip, `${file.replace(/[^/]+$/, "")}_rels/${file.split("/").pop()}.rels`);
    for (const r of srel.values()) {
      if (!r.type.endsWith("/notesSlide")) continue;
      const nx = xml(zip, resolve(file.replace(/\/[^/]+$/, ""), r.target));
      if (!nx) continue;
      const texts: string[] = [];
      for (const sp of descendants(nx, "sp")) {
        if (descendants(sp, "ph")[0]?.attrs.type === "body") {
          const tx = kid(sp, "txBody");
          if (tx) texts.push(...paragraphs(tx).map((p) => runsText(p.runs)));
        }
      }
      if (texts.length) notes = texts.join("\n");
    }
    sections.push({ title: title || `Slide ${idx + 1}`, kind: "slide", blocks, ...(notes ? { notes } : {}) });
  });
  const meta: Record<string, unknown> = { ...coreProps(zip), slides: sections.length };
  return { format: "pptx", title: (meta.title as string | undefined) || sections[0]?.title, meta, sections };
}

/* ---------------------------------------------------------------- ODF */

function odfRuns(n: XNode, acc: Run[] = [], href?: string): Run[] {
  for (const c of n.children) {
    if (c.name === "#text") { acc.push({ text: c.text ?? "", href }); continue; }
    const l = local(c.name);
    if (l === "s") acc.push({ text: " ".repeat(Math.min(Number(c.attrs["text:c"] ?? 1), 100)), href });
    else if (l === "tab") acc.push({ text: "\t", href });
    else if (l === "line-break") acc.push({ text: "\n", href });
    else if (l === "a") odfRuns(c, acc, c.attrs["xlink:href"] || href);
    else if (l === "note" || l === "annotation") continue;
    else odfRuns(c, acc, href);
  }
  return acc;
}

export function parseOdf(zip: Zip, ext: string): Doc {
  const content = xml(zip, "content.xml");
  if (!content) throw new ExtractError("content.xml não encontrado: não parece um arquivo OpenDocument válido.");
  const body = descendants(content, "body")[0];
  const sections: Section[] = [];
  let truncated = false;

  const tableRows = (tbl: XNode): { rows: Cell[][]; trunc: boolean } => {
    const rows: Cell[][] = [];
    let trunc = false;
    const eachRow = (n: XNode) => {
      for (const r of kids(n)) {
        if (is(r, "table-row")) {
          const repeat = Math.min(Number(r.attrs["table:number-rows-repeated"] ?? 1), MAX_ROWS);
          const cells: Cell[] = [];
          for (const c of kids(r)) {
            if (!is(c, "table-cell") && !is(c, "covered-table-cell")) continue;
            const crep = Number(c.attrs["table:number-columns-repeated"] ?? 1);
            const vt = c.attrs["office:value-type"];
            let v: Cell = null;
            if (vt === "float" || vt === "percentage" || vt === "currency") v = Number(c.attrs["office:value"]);
            else if (vt === "date") v = c.attrs["office:date-value"] ?? null;
            else if (vt === "time") v = c.attrs["office:time-value"] ?? null;
            else if (vt === "boolean") v = c.attrs["office:boolean-value"] === "true";
            else {
              const t = kids(c, "p").map((p) => runsText(odfRuns(p))).join("\n");
              v = t === "" ? null : t;
            }
            if (v === null && crep > 8) continue; // colunas vazias "infinitas"
            for (let k = 0; k < Math.min(crep, 64); k++) cells.push(v);
          }
          while (cells.length && cells[cells.length - 1] === null) cells.pop();
          if (cells.length === 0 && repeat > 1) continue;
          for (let k = 0; k < repeat; k++) {
            if (rows.length >= MAX_ROWS) { trunc = true; return; }
            rows.push(cells.slice(0, MAX_COLS));
          }
        } else if (is(r, "table-row-group") || is(r, "table-header-rows") || is(r, "table-rows")) eachRow(r);
      }
    };
    eachRow(tbl);
    while (rows.length && rows[rows.length - 1].every((c) => c === null)) rows.pop();
    const w = Math.max(0, ...rows.map((r) => r.length));
    for (const r of rows) while (r.length < w) r.push(null);
    return { rows, trunc };
  };

  if (ext === "ods") {
    for (const t of descendants(body, "table")) {
      const { rows, trunc } = tableRows(t);
      if (trunc) truncated = true;
      sections.push({ title: t.attrs["table:name"], kind: "sheet", blocks: rows.length ? [{ type: "table", rows, header: true }] : [], meta: { rows: rows.length } });
    }
  } else if (ext === "odp") {
    descendants(body, "page").forEach((pg, i) => {
      const blocks: Block[] = [];
      let title: string | undefined;
      for (const fr of descendants(pg, "frame")) {
        const isTitle = fr.attrs["presentation:class"] === "title";
        for (const p of descendants(fr, "p")) {
          const runs = mergeRuns(odfRuns(p));
          if (!runsText(runs).trim()) continue;
          if (isTitle) title = (title ? title + " " : "") + runsText(runs).trim();
          else blocks.push({ type: "paragraph", runs });
        }
      }
      sections.push({ title: title || pg.attrs["draw:name"] || `Slide ${i + 1}`, kind: "slide", blocks });
    });
  } else {
    const blocks: Block[] = [];
    const walk = (n: XNode) => {
      for (const c of kids(n)) {
        const l = local(c.name);
        if (l === "h") {
          const runs = mergeRuns(odfRuns(c));
          if (runsText(runs).trim()) blocks.push({ type: "heading", level: Number(c.attrs["text:outline-level"] ?? 1), runs });
        } else if (l === "p") {
          const runs = mergeRuns(odfRuns(c));
          if (runsText(runs).trim()) blocks.push({ type: "paragraph", runs });
        } else if (l === "list") {
          const walkList = (ln: XNode) => {
            for (const li of kids(ln, "list-item")) {
              for (const x of kids(li)) {
                if (is(x, "p") || is(x, "h")) pushListItem(blocks, false, mergeRuns(odfRuns(x)));
                else if (is(x, "list")) walkList(x);
              }
            }
          };
          walkList(c);
        } else if (l === "table") {
          const { rows, trunc } = tableRows(c);
          if (trunc) truncated = true;
          if (rows.length) blocks.push({ type: "table", rows, header: false });
        } else if (l === "section" || l === "text") walk(c);
      }
    };
    walk(kid(body, "text") ?? body);
    sections.push({ blocks });
  }

  const meta: Record<string, unknown> = {};
  const mx = xml(zip, "meta.xml");
  if (mx) {
    for (const n of descendants(mx, "title")) if (textOf(n).trim()) meta.title = textOf(n).trim();
    for (const n of descendants(mx, "initial-creator")) if (textOf(n).trim()) meta.author = textOf(n).trim();
    for (const n of descendants(mx, "creation-date")) meta.created = textOf(n).trim();
  }
  const first = sections[0]?.blocks.find((b) => b.type === "heading") as Extract<Block, { type: "heading" }> | undefined;
  return { format: ext, title: (meta.title as string | undefined) || (first && runsText(first.runs)) || undefined, meta, sections, truncated: truncated || undefined };
}
