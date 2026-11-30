"use client";
import { useCallback, useEffect, useState } from "react";
import "./admin.css";
import Dashboard from "./Dashboard";
import { Icon } from "./util";

export default function AdminPage() {
  const [auth, setAuth] = useState<"loading" | "in" | "out">("loading");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/auth", { cache: "no-store" }).then((r) => r.json()).then((d) => setAuth(d.authenticated ? "in" : "out")).catch(() => setAuth("out"));
  }, []);
  const logout = useCallback(() => { setAuth("out"); setPassword(""); }, []);

  async function login(e: React.FormEvent) {
    e.preventDefault(); setError(""); setBusy(true);
    try {
      const res = await fetch("/api/auth", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
      const d = await res.json().catch(() => ({}));
      if (res.ok) setAuth("in"); else setError(d.error || "Não foi possível entrar.");
    } catch { setError("Sem conexão com o servidor."); } finally { setBusy(false); }
  }

  if (auth === "loading") return <div className="adm login-wrap"><span className="spin big" /></div>;
  if (auth === "out") {
    return (
      <div className="adm login-wrap">
        <form className="login" onSubmit={login}>
          <span className="logo big"><Icon name="lock" size={26} /></span>
          <h1>Painel do CDN</h1>
          <p className="muted">Acesso restrito. Seus arquivos ficam criptografados no GitHub.</p>
          <input type="password" autoFocus placeholder="Senha" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          {error && <p className="err small">{error}</p>}
          <button className="btn primary wide" disabled={busy || !password}>{busy ? <span className="spin" /> : "Entrar"}</button>
        </form>
      </div>
    );
  }
  return <div className="adm"><Dashboard onLogout={logout} /></div>;
}
