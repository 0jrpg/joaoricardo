/** Página HTML de visualização (para humanos). Sem scripts; CSP bloqueia tudo que não seja estilo inline. */
import { esc } from "./extract/model";

export const VIEWER_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors *";

export type ViewerLink = { label: string; href: string };

export function viewerPage(opts: { title: string; subtitle: string; badge: string; body: string; links: ViewerLink[]; lang?: string }): string {
  const links = opts.links.map((l) => `<a class="btn" href="${esc(l.href)}">${esc(l.label)}</a>`).join("");
  return `<!doctype html>
<html lang="${opts.lang || "pt-BR"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(opts.title)}</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1b1f27;--mut:#6b7280;--line:#e5e7eb;--card:#f7f8fa;--acc:#3b6df0}
@media(prefers-color-scheme:dark){:root{--bg:#0f1115;--fg:#e7e9ee;--mut:#9aa3b2;--line:#262a33;--card:#171a21;--acc:#7aa2ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{position:sticky;top:0;z-index:2;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(8px);border-bottom:1px solid var(--line)}
.bar{max-width:980px;margin:0 auto;padding:12px 20px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.bar h1{font-size:15px;margin:0;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:46ch}
.sub{color:var(--mut);font-size:13px}.badge{font-size:11px;text-transform:uppercase;letter-spacing:.06em;padding:2px 8px;border-radius:99px;background:var(--card);border:1px solid var(--line);color:var(--mut)}
.sp{flex:1}.btn{font-size:13px;text-decoration:none;color:var(--fg);padding:6px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card)}.btn:hover{border-color:var(--acc);color:var(--acc)}
main{max-width:980px;margin:0 auto;padding:28px 20px 80px}
h1,h2,h3,h4{line-height:1.25}main h1{font-size:1.9em}main h2{font-size:1.45em;margin-top:1.8em}
a{color:var(--acc)}hr{border:0;border-top:1px solid var(--line)}
.tablewrap{overflow:auto;border:1px solid var(--line);border-radius:10px;margin:1em 0}
table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:7px 12px;border-bottom:1px solid var(--line);border-right:1px solid var(--line);text-align:left;vertical-align:top;white-space:pre-wrap}
th{background:var(--card);position:sticky;top:0;font-weight:600}tr:last-child td{border-bottom:0}td:last-child,th:last-child{border-right:0}
pre{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;overflow:auto;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.92em}
.section-title{border-bottom:1px solid var(--line);padding-bottom:.3em}
section[data-kind=slide]{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:6px 26px 18px;margin:22px 0}
.notes{margin-top:14px;padding:10px 14px;border-left:3px solid var(--acc);color:var(--mut);font-size:14px}.notes p{margin:4px 0 0}
.warn{padding:10px 14px;border:1px solid #d9a441;border-radius:8px;color:#d9a441}
.ln{display:grid;grid-template-columns:auto 1fr}.ln pre{margin:0;border-radius:0;border:0}.ln .nums{color:var(--mut);text-align:right;user-select:none;background:var(--card);border-right:1px solid var(--line)}
.codewrap{border:1px solid var(--line);border-radius:10px;overflow:auto}
</style></head><body>
<header><div class="bar"><h1>${esc(opts.title)}</h1><span class="badge">${esc(opts.badge)}</span><span class="sub">${esc(opts.subtitle)}</span><span class="sp"></span>${links}</div></header>
<main>${opts.body}</main></body></html>`;
}

/** Corpo para texto/código com numeração de linhas. */
export function codeBody(text: string): string {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const nums = lines.map((_, i) => i + 1).join("\n");
  return `<div class="codewrap"><div class="ln"><pre class="nums">${nums}</pre><pre><code>${esc(text)}</code></pre></div></div>`;
}

export function errorPage(title: string, message: string, status = 500): { html: string; status: number } {
  return {
    status,
    html: `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{height:100vh;margin:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;font-family:system-ui,sans-serif;background:#0f1115;color:#e7e9ee;text-align:center;padding:24px}h1{margin:0;font-size:64px}p{margin:0;color:#9aa3b2}</style></head><body><h1>${esc(title)}</h1><p>${esc(message)}</p></body></html>`,
  };
}
