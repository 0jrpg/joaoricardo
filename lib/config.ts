/**
 * Configuração central (lida do ambiente em tempo de execução, nunca no build).
 */

export const MiB = 1024 * 1024;

function num(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const n = raw ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variável de ambiente ausente: ${name}`);
  return v;
}

export function githubConfig() {
  const clean = (s: string) => s.replace(/^\/+|\/+$/g, "");
  return {
    token: env("GITHUB_TOKEN"),
    owner: env("GITHUB_OWNER"),
    repo: env("GITHUB_REPO"),
    branch: process.env.GITHUB_BRANCH || "main",
    // Onde o cofre criptografado fica dentro do repositório.
    vaultRoot: clean(process.env.GITHUB_VAULT_PATH || "vault"),
    // Pasta antiga, com arquivos em texto puro (só leitura + migração).
    legacyRoot: clean(process.env.GITHUB_FILES_PATH || "files"),
    api: (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/$/, ""),
    raw: (process.env.GITHUB_RAW_URL || "https://raw.githubusercontent.com").replace(/\/$/, ""),
  };
}

export function limits() {
  // O corpo de uma requisição na Vercel é limitado a ~4,5 MB, então um chunk
  // enviado pelo painel nunca passa de 3,5 MiB.
  const large = num("LARGE_CHUNK_KB", 3072, 64, 3584) * 1024;
  return {
    chunkSize: Math.min(num("CHUNK_KB", 1024, 16, 3584) * 1024, large),
    largeChunkSize: large,
    largeFileThreshold: num("LARGE_FILE_MB", 25, 1, 100000) * MiB,
    maxFileSize: num("MAX_FILE_MB", 500, 1, 100000) * MiB,
  };
}

/** Tamanho de chunk para um arquivo (arquivos > 25 MB usam chunks maiores). */
export function chunkSizeFor(size: number): number {
  const l = limits();
  return size > l.largeFileThreshold ? l.largeChunkSize : l.chunkSize;
}

export function cacheControl(): string {
  const s = num("CACHE_SMAXAGE", 300, 0, 31536000);
  const m = num("CACHE_MAXAGE", 60, 0, 31536000);
  if (s === 0 && m === 0) return "no-store";
  return `public, max-age=${m}, s-maxage=${s}, stale-while-revalidate=86400, stale-if-error=604800`;
}

export function autoViewer(): boolean {
  return (process.env.AUTO_VIEWER || "true").toLowerCase() !== "false";
}

/** Primeiros segmentos que colidem com rotas do próprio app. */
export const RESERVED_FIRST_SEGMENTS = new Set(["raw", "_next", "api", "admin"]);
