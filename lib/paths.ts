/** Utilitários de caminho — sem dependências de Node, usados no servidor e no painel. */

export function normalizePath(input: string): string {
  const parts = String(input ?? "")
    .normalize("NFC")
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s !== "" && s !== ".");
  if (parts.length === 0) throw new Error("Caminho vazio.");
  for (const p of parts) {
    if (p === "..") throw new Error('Caminho inválido: ".." não é permitido.');
    if (/[\u0000-\u001f\u007f]/.test(p)) throw new Error("Caminho contém caracteres de controle.");
    if (p.length > 255) throw new Error("Nome muito longo (máx. 255 caracteres).");
  }
  const out = parts.join("/");
  if (out.length > 1024) throw new Error("Caminho muito longo.");
  return out;
}

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

export function baseName(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? path : path.slice(i + 1);
}

export function joinPath(...parts: string[]): string {
  return parts.filter(Boolean).join("/");
}

export function extOf(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/** "a/b/c" -> ["a", "a/b", "a/b/c"] */
export function ancestors(path: string): string[] {
  const parts = path.split("/");
  const out: string[] = [];
  for (let i = 1; i <= parts.length; i++) out.push(parts.slice(0, i).join("/"));
  return out;
}

/** "relatorio.pdf" -> "relatorio (2).pdf" */
export function withSuffix(path: string, n: number): string {
  const dir = parentOf(path);
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  const stem = dot <= 0 ? name : name.slice(0, dot);
  const ext = dot <= 0 ? "" : name.slice(dot);
  return joinPath(dir, `${stem} (${n})${ext}`);
}
