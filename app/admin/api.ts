export class AuthError extends Error {
  constructor(m = "Sessão expirada.") { super(m); this.name = "AuthError"; }
}

export async function api<T = any>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", cache: "no-store", ...init });
  if (res.status === 401) throw new AuthError("Sessão expirada.");
  let data: any = {};
  try { data = await res.json(); } catch { /* corpo vazio */ }
  if (!res.ok) throw new Error(data?.error || `Erro HTTP ${res.status}`);
  return data as T;
}

export const post = <T = any>(url: string, body: unknown) =>
  api<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export type FileItem = {
  path: string; size: number; mime: string; kind: string; chunkSize: number; chunks: number;
  createdAt: string; updatedAt: string; etag: string;
};
export type Limits = { chunkSize: number; largeChunkSize: number; largeFileThreshold: number; maxFileSize: number };
export type State = {
  files: FileItem[]; folders: string[]; updatedAt: string; limits: Limits; analytics: boolean;
  system: { owner: string; repo: string; branch: string; vaultRoot: string; keyFingerprint: string };
};
