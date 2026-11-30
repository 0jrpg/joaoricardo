import { NextRequest, NextResponse } from "next/server";
import { checkPassword, COOKIE_NAME, isAuthenticated, loginAllowed, loginFailed, loginOk, makeToken, sessionMaxAge } from "@/lib/auth";
import { vaultKeyConfigured } from "@/lib/crypto";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ip = (req: NextRequest) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";

export async function GET() {
  return NextResponse.json({ authenticated: await isAuthenticated() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  const who = ip(req);
  if (!loginAllowed(who)) return NextResponse.json({ error: "Muitas tentativas. Aguarde alguns minutos." }, { status: 429 });
  if (!process.env.ADMIN_PASSWORD || !vaultKeyConfigured()) {
    return NextResponse.json({ error: "Servidor sem ADMIN_PASSWORD ou VAULT_KEY configuradas." }, { status: 500 });
  }
  let password = "";
  try { password = String((await req.json()).password ?? ""); } catch { /* corpo inválido */ }
  if (!password || !checkPassword(password)) {
    loginFailed(who);
    return NextResponse.json({ error: "Senha incorreta." }, { status: 401 });
  }
  loginOk(who);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE_NAME, makeToken(), {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/", maxAge: sessionMaxAge,
  });
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(COOKIE_NAME);
  return res;
}
