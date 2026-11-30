"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Analytics from "./Analytics";
import Files from "./Files";
import System from "./System";
import { api, AuthError, type State } from "./api";
import { runUploads, type UploadJob } from "./upload";
import { Icon, fmtBytes, fmtNum } from "./util";

type Tab = "files" | "analytics" | "system";
type Toast = { id: number; msg: string; kind: "ok" | "err" };

export default function Dashboard({ onLogout }: { onLogout: () => void }) {
  const [tab, setTab] = useState<Tab>("files");
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [, tick] = useState(0);
  const [panelOpen, setPanelOpen] = useState(true);
  const [ask, setAsk] = useState<{ items: { file: File; path: string }[]; conflicts: number } | null>(null);
  const jobs = useRef<UploadJob[]>([]);
  const running = useRef(false);
  const cancel = useRef({ cancelled: false });
  const searchRef = useRef<HTMLInputElement>(null);

  const toast = useCallback((msg: string, kind: "ok" | "err" = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "err" ? 7000 : 3800);
  }, []);

  const refresh = useCallback(async () => {
    try { setState(await api<State>("/api/admin/state")); setError(""); }
    catch (e) { if (e instanceof AuthError) onLogout(); else setError(e instanceof Error ? e.message : String(e)); }
  }, [onLogout]);
  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "/" && (e.target as HTMLElement).tagName !== "INPUT") { e.preventDefault(); searchRef.current?.focus(); } };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, []);

  /* ---------- fila de uploads ---------- */
  const drain = useCallback(async (mode: "replace" | "rename", limits: State["limits"]) => {
    if (running.current) return;
    running.current = true; cancel.current = { cancelled: false };
    try {
      for (;;) {
        const batch = jobs.current.filter((j) => j.status === "queued");
        if (!batch.length) break;
        await runUploads(batch, limits, mode, () => tick((n) => n + 1), cancel.current);
        await refresh();
      }
      const done = jobs.current.filter((j) => j.status === "done").length, bad = jobs.current.filter((j) => j.status === "error").length;
      if (done) toast(`${done} arquivo(s) enviado(s) e criptografado(s).`);
      if (bad) toast(`${bad} arquivo(s) com erro — veja o painel de envio.`, "err");
    } catch (e) {
      if (e instanceof AuthError) onLogout(); else toast(e instanceof Error ? e.message : String(e), "err");
    } finally { running.current = false; tick((n) => n + 1); }
  }, [refresh, toast, onLogout]);

  const enqueue = useCallback((items: { file: File; path: string }[], mode: "replace" | "rename") => {
    if (!state) return;
    for (const it of items) jobs.current.push({ key: Math.random().toString(36).slice(2), file: it.file, path: it.path, status: "queued", sent: 0, chunks: 0, chunkSize: 0 });
    setPanelOpen(true); tick((n) => n + 1);
    void drain(mode, state.limits);
  }, [state, drain]);

  const startUploads = useCallback((items: { file: File; path: string }[]) => {
    if (!state) return;
    const existing = new Set(state.files.map((f) => f.path));
    const conflicts = items.filter((i) => existing.has(i.path)).length;
    if (conflicts) setAsk({ items, conflicts }); else enqueue(items, "replace");
  }, [state, enqueue]);

  const J = jobs.current;
  const active = J.filter((j) => j.status === "queued" || j.status === "uploading" || j.status === "committing");
  const totalBytes = J.reduce((s, j) => s + j.file.size, 0);
  const sentBytes = J.reduce((s, j) => s + (j.status === "done" || j.status === "committing" ? j.file.size : j.sent), 0);
  const pct = totalBytes ? Math.min(100, Math.round((sentBytes / totalBytes) * 100)) : 0;

  const totalSize = useMemo(() => state?.files.reduce((s, f) => s + f.size, 0) ?? 0, [state]);

  const nav: { id: Tab; label: string; icon: string }[] = [{ id: "files", label: "Arquivos", icon: "folder" }, { id: "analytics", label: "Analytics", icon: "chart" }, { id: "system", label: "Sistema", icon: "shield" }];

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand"><span className="logo"><Icon name="database" size={20} /></span><div><b>CDN</b><span className="muted small">joaoricardo</span></div></div>
        <nav>{nav.map((n) => <button key={n.id} className={tab === n.id ? "on" : ""} onClick={() => setTab(n.id)}><Icon name={n.icon} size={18} />{n.label}</button>)}</nav>
        <div className="side-foot">
          <div className="meter"><div className="meter-top"><span className="muted small">Cofre</span><b>{fmtBytes(totalSize)}</b></div>
            <div className="meter-bar"><i style={{ width: `${Math.min(100, (totalSize / (1024 ** 3)) * 100)}%` }} /></div>
            <span className="muted small">{state ? `${fmtNum(state.files.length)} arquivos · ${fmtNum(state.files.reduce((s, f) => s + f.chunks, 0))} chunks` : "…"}</span>
            <span className="lock-line"><Icon name="lock" size={12} /> criptografado de ponta a ponta</span></div>
          <button className="nav-btn" onClick={async () => { await fetch("/api/auth", { method: "DELETE" }); onLogout(); }}><Icon name="logout" size={18} />Sair</button>
        </div>
      </aside>

      <div className="main">
        <header className="top">
          <div className="search"><Icon name="search" size={17} /><input ref={searchRef} value={search} onChange={(e) => { setSearch(e.target.value); if (tab !== "files") setTab("files"); }} placeholder="Buscar arquivos e pastas…  ( / )" />{search && <button className="icon-btn" onClick={() => setSearch("")}><Icon name="x" size={15} /></button>}</div>
          <button className="icon-btn" title="Atualizar" onClick={() => refresh().then(() => toast("Atualizado."))}><Icon name="refresh" size={18} /></button>
        </header>
        <div className="content">
          {error && <div className="notice err"><Icon name="alert" size={18} /><div><b>Não consegui falar com o servidor.</b> {error} <button className="link" onClick={refresh}>Tentar de novo</button></div></div>}
          {!state && !error && <div className="skeleton tall" />}
          {state && tab === "files" && <Files state={state} search={search} onRefresh={refresh} toast={toast} startUploads={startUploads} />}
          {state && tab === "analytics" && <Analytics state={state} />}
          {state && tab === "system" && <System state={state} toast={toast} onRefresh={refresh} />}
        </div>
      </div>

      {J.length > 0 && (
        <div className={`uploads ${panelOpen ? "open" : ""}`}>
          <header onClick={() => setPanelOpen((o) => !o)}>
            <span className={active.length ? "spin" : "okdot"}>{!active.length && <Icon name="check" size={12} />}</span>
            <b>{active.length ? `Enviando ${active.length} de ${J.length}` : `${J.filter((j) => j.status === "done").length} enviado(s)`}</b>
            <span className="muted small">{pct}% · {fmtBytes(sentBytes)} / {fmtBytes(totalBytes)}</span><span className="sp" />
            {active.length > 0 && <button className="link" onClick={(e) => { e.stopPropagation(); cancel.current.cancelled = true; }}>Cancelar</button>}
            {!active.length && <button className="link" onClick={(e) => { e.stopPropagation(); jobs.current = []; tick((n) => n + 1); }}>Limpar</button>}
          </header>
          <div className="bar"><i style={{ width: `${pct}%` }} /></div>
          {panelOpen && (
            <ul>{J.slice(-40).reverse().map((j) => (
              <li key={j.key} className={j.status}>
                <div className="u-top"><span className="nm" title={j.path}>{j.path}</span><span className="muted small">{j.status === "uploading" ? `${Math.round((j.sent / Math.max(j.file.size, 1)) * 100)}%` : j.status === "queued" ? "na fila" : j.status === "committing" ? "gravando…" : j.status === "done" ? (j.finalPath && j.finalPath !== j.path ? "renomeado" : "pronto") : j.status === "skipped" ? "ignorado" : "erro"}</span></div>
                {(j.status === "uploading" || j.status === "committing") && <div className="bar thin"><i style={{ width: `${j.status === "committing" ? 100 : (j.sent / Math.max(j.file.size, 1)) * 100}%` }} /></div>}
                <span className="muted small">{fmtBytes(j.file.size)}{j.chunks ? ` · ${j.chunks} chunk(s) criptografado(s)` : ""}{j.error ? ` · ${j.error}` : ""}{j.finalPath && j.finalPath !== j.path ? ` → ${j.finalPath}` : ""}</span>
              </li>
            ))}</ul>
          )}
        </div>
      )}

      {ask && (
        <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && setAsk(null)}>
          <div className="modal"><header><h3>Arquivos que já existem</h3></header>
            <p><b>{ask.conflicts}</b> de {ask.items.length} arquivo(s) já existem no mesmo caminho.</p>
            <p className="muted small">Substituir mantém a mesma URL (quem usa o link passa a ver a versão nova). “Manter ambos” envia o novo como <code>nome (2).ext</code>.</p>
            <div className="actions"><button className="btn" onClick={() => setAsk(null)}>Cancelar</button>
              <button className="btn" onClick={() => { enqueue(ask.items, "rename"); setAsk(null); }}>Manter ambos</button>
              <button className="btn primary" onClick={() => { enqueue(ask.items, "replace"); setAsk(null); }}>Substituir</button></div>
          </div>
        </div>
      )}

      <div className="toasts">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}><Icon name={t.kind === "ok" ? "check" : "alert"} size={16} />{t.msg}</div>)}</div>
    </div>
  );
}
