/**
 * Criptografia do cofre: AES-256-GCM, uma chave derivada por objeto (HKDF) e
 * nonce aleatório por chunk. O "AAD" amarra cada chunk ao seu objeto e posição,
 * então trocar/reordenar chunks no GitHub é detectado na hora de decifrar.
 *
 * Formato de cada arquivo cifrado:
 *   "JV1" (3) | slot da chave (1) | nonce (12) | texto cifrado | tag GCM (16)
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  scryptSync,
} from "node:crypto";

const MAGIC = Buffer.from("JV1");
const HEADER = 3 + 1 + 12;
const TAG = 16;

export const ENCRYPTION_OVERHEAD = HEADER + TAG;

const masters = new Map<string, Buffer>();

function parseKey(raw: string): Buffer {
  const v = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(v)) return Buffer.from(v, "hex");
  if (/^[A-Za-z0-9+/_-]{43}={0,2}$/.test(v)) {
    const b = Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (b.length === 32) return b;
  }
  // Frase-senha: derivada de forma determinística (scrypt).
  return scryptSync(v, "cdn-vault-v1", 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function master(slot: number): Buffer | null {
  const name = slot === 0 ? "VAULT_KEY" : "VAULT_KEY_PREVIOUS";
  const raw = process.env[name];
  if (!raw) return null;
  const cacheKey = `${name}:${raw}`;
  let k = masters.get(cacheKey);
  if (!k) {
    k = parseKey(raw);
    masters.set(cacheKey, k);
  }
  return k;
}

export function vaultKeyConfigured(): boolean {
  return !!process.env.VAULT_KEY;
}

/** Impressão digital curta da chave (pra conferir se duas instalações usam a mesma). */
export function keyFingerprint(): string {
  const m = master(0);
  if (!m) return "";
  return createHash("sha256").update("fp:").update(m).digest("hex").slice(0, 8);
}

const derived = new Map<string, Buffer>();

function deriveKey(slot: number, context: string): Buffer {
  const m = master(slot);
  if (!m) throw new Error(slot === 0 ? "VAULT_KEY não configurada." : "VAULT_KEY_PREVIOUS não configurada.");
  const cacheKey = `${slot}|${context}`;
  let k = derived.get(cacheKey);
  if (!k) {
    k = Buffer.from(hkdfSync("sha256", m, Buffer.from("jv1-salt"), Buffer.from(context), 32));
    if (derived.size > 500) derived.clear();
    derived.set(cacheKey, k);
  }
  return k;
}

/** Cifra `plain`. `context` define a chave; `aad` amarra o conteúdo à posição. */
export function seal(plain: Buffer, context: string, aad: string): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(0, context), nonce);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, Buffer.from([0]), nonce, ct, cipher.getAuthTag()]);
}

export class DecryptError extends Error {
  constructor(message = "Falha ao decifrar (chave errada ou dado corrompido).") {
    super(message);
    this.name = "DecryptError";
  }
}

export function open(blob: Buffer, context: string, aad: string): Buffer {
  if (blob.length < HEADER + TAG || !blob.subarray(0, 3).equals(MAGIC)) {
    throw new DecryptError("Formato de arquivo cifrado inválido.");
  }
  const headerSlot = blob[3];
  const slots = headerSlot === 1 ? [1, 0] : [0, 1];
  const nonce = blob.subarray(4, HEADER);
  const tag = blob.subarray(blob.length - TAG);
  const ct = blob.subarray(HEADER, blob.length - TAG);
  for (const slot of slots) {
    if (!master(slot)) continue;
    try {
      const d = createDecipheriv("aes-256-gcm", deriveKey(slot, context), nonce);
      d.setAAD(Buffer.from(aad));
      d.setAuthTag(tag);
      return Buffer.concat([d.update(ct), d.final()]);
    } catch {
      /* tenta a outra chave */
    }
  }
  throw new DecryptError();
}

export const ctx = {
  chunk: (id: string) => `chunk:${id}`,
  manifest: (id: string) => `manifest:${id}`,
  index: () => "index",
};

export const aad = {
  chunk: (id: string, i: number) => `chunk:${id}:${i}`,
  manifest: (id: string) => `manifest:${id}`,
  index: () => "index:v1",
};

export function randomId(): string {
  return randomBytes(16).toString("hex");
}

/** Chave para assinar sessões do painel (muda se a senha ou a chave mudarem). */
export function sessionKey(): Buffer {
  const m = master(0);
  if (!m) throw new Error("VAULT_KEY não configurada.");
  const pw = process.env.ADMIN_PASSWORD || "";
  return Buffer.from(hkdfSync("sha256", m, createHash("sha256").update(pw).digest(), Buffer.from("session"), 32));
}
