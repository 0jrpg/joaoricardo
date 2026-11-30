/**
 * Sessão do painel: cookie httpOnly com token assinado (HMAC) e validade.
 * (Antes o cookie guardava a própria senha.) Inclui rate limit de login e
 * checagem de origem nas rotas que alteram dados.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { sessionKey } from "./crypto";

export const COOKIE_NAME = "admin_session";
const TTL_S = 60 * 60 * 24 * 7;

const sha = (s: string) => createHash("sha256").update(s).digest();

export function checkPassword(password: string): boolean {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) throw new Error("Variável ADMIN_PASSWORD não configurada.");
  return timingSafeEqual(sha(password), sha(expected));
}

export function makeToken(now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(now / 1000) + TTL_S })).toString("base64url");
  const sig = createHmac("sha256", sessionKey()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyToken(token: string | undefined, now = Date.now()): boolean {
  if (!token) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const expected = createHmac("sha256", sessionKey()).update(payload).digest();
  let given: Buffer;
  try { given = Buffer.from(sig, "base64url"); } catch { return false; }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
    return typeof exp === "number" && exp * 1000 > now;
  } catch { return false; }
}

export const sessionMaxAge = TTL_S;

export async function isAuthenticated(): Promise<boolean> {
  try {
    if (!process.env.ADMIN_PASSWORD) return false;
    return verifyToken((await cookies()).get(COOKIE_NAME)?.value);
  } catch { return false; }
}

/** Retorna uma resposta de erro se a requisição não for do admin (ou não for same-origin); senão null. */
export async function requireAdmin(req: Request, opts: { write?: boolean } = {}): Promise<NextResponse | null> {
  if (!(await isAuthenticated())) return NextResponse.json({ error: "Não autenticado." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  if (opts.write) {
    const site = req.headers.get("sec-fetch-site");
    const origin = req.headers.get("origin");
    const host = req.headers.get("host");
    const sameOrigin = origin ? (() => { try { return new URL(origin).host === host; } catch { return false; } })() : site === null || site === "same-origin" || site === "none";
    if (!sameOrigin) return NextResponse.json({ error: "Origem não permitida." }, { status: 403 });
  }
  return null;
}

/* rate limit simples (por instância) para tentativas de login */
const attempts = new Map<string, { n: number; reset: number }>();
export function loginAllowed(ip: string): boolean {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.reset < now) return true;
  return a.n < 8;
}
export function loginFailed(ip: string) {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || a.reset < now) attempts.set(ip, { n: 1, reset: now + 10 * 60 * 1000 });
  else a.n++;
  if (attempts.size > 5000) attempts.clear();
}
export function loginOk(ip: string) { attempts.delete(ip); }
