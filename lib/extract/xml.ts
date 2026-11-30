/** Parser XML tolerante e rápido o bastante para OOXML/ODF (sem dependências). */

export type XNode = { name: string; attrs: Record<string, string>; children: XNode[]; text?: string };

const ENT: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", mdash: "—", ndash: "–", hellip: "…",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™", bull: "•", middot: "·", laquo: "«", raquo: "»",
};
export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return ""; }
    }
    return ENT[e] ?? m;
  });
}

const ATTR = /([^\s=\/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function parseXml(src: string, maxNodes = 3_000_000): XNode {
  const root: XNode = { name: "#root", attrs: {}, children: [] };
  const stack: XNode[] = [root];
  let nodes = 0;
  let i = 0;
  const n = src.length;
  const top = () => stack[stack.length - 1];
  const pushText = (t: string, raw = false) => {
    if (!t) return;
    if (!raw && /^\s*$/.test(t) && t.includes("\n")) return; // espaço de formatação entre tags
    top().children.push({ name: "#text", attrs: {}, children: [], text: raw ? t : decodeEntities(t) });
  };
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt === -1) { pushText(src.slice(i)); break; }
    if (lt > i) pushText(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt + 4); i = e === -1 ? n : e + 3; continue; }
    if (src.startsWith("<![CDATA[", lt)) { const e = src.indexOf("]]>", lt + 9); pushText(src.slice(lt + 9, e === -1 ? n : e), true); i = e === -1 ? n : e + 3; continue; }
    if (src.startsWith("<?", lt)) { const e = src.indexOf("?>", lt + 2); i = e === -1 ? n : e + 2; continue; }
    if (src.startsWith("<!", lt)) { const e = src.indexOf(">", lt + 2); i = e === -1 ? n : e + 1; continue; }
    // fim da tag respeitando '>' dentro de aspas
    let j = lt + 1;
    let q = "";
    for (; j < n; j++) {
      const c = src[j];
      if (q) { if (c === q) q = ""; } else if (c === '"' || c === "'") q = c; else if (c === ">") break;
    }
    const raw = src.slice(lt + 1, j);
    i = j + 1;
    if (raw[0] === "/") { if (stack.length > 1) stack.pop(); continue; }
    const selfClose = raw.endsWith("/");
    const body = selfClose ? raw.slice(0, -1) : raw;
    const sp = body.search(/\s/);
    const name = sp === -1 ? body : body.slice(0, sp);
    const attrs: Record<string, string> = {};
    if (sp !== -1) {
      ATTR.lastIndex = 0;
      let m: RegExpExecArray | null;
      const rest = body.slice(sp);
      while ((m = ATTR.exec(rest))) attrs[m[1]] = decodeEntities(m[2] ?? m[3] ?? "");
    }
    const node: XNode = { name, attrs, children: [] };
    if (++nodes > maxNodes) throw new Error("XML grande demais para visualizar.");
    top().children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root;
}

/* ------------- helpers (comparação por nome local, ignorando prefixo de namespace) */

export const local = (name: string) => name.slice(name.indexOf(":") + 1);
export const is = (n: XNode, l: string) => local(n.name) === l;

export function kids(n: XNode | undefined | null, l?: string): XNode[] {
  if (!n) return [];
  return l ? n.children.filter((c) => is(c, l)) : n.children.filter((c) => c.name !== "#text");
}
export function kid(n: XNode | undefined | null, l: string): XNode | undefined {
  return n?.children.find((c) => is(c, l));
}
export function descendants(n: XNode, l: string, out: XNode[] = []): XNode[] {
  for (const c of n.children) {
    if (is(c, l)) out.push(c);
    if (c.children.length) descendants(c, l, out);
  }
  return out;
}
export function attr(n: XNode | undefined | null, l: string): string | undefined {
  if (!n) return undefined;
  for (const k in n.attrs) if (local(k) === l) return n.attrs[k];
  return undefined;
}
export function textOf(n: XNode): string {
  if (n.name === "#text") return n.text ?? "";
  let s = "";
  for (const c of n.children) s += textOf(c);
  return s;
}
