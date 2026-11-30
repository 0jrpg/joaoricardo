"use client";
import { useEffect, useMemo, useState } from "react";
import { api, type State } from "./api";
import { BarChart, Donut, HBars } from "./Charts";
import { Icon, KIND_COLOR, baseName, fmtBytes, fmtNum, kindLabel, urlOf } from "./util";

type Stats = {
  configured: boolean; days: { date: string; hits: number; bytes: number; s2: number; s3: number; s4: number; s5: number }[]; hours: number[];
  totals: { hits: number; bytes: number; errors: number }; top: { path: string; hits: number }[];
  countries: { name: string; hits: number }[]; referrers: { name: string; hits: number }[]; kinds: { name: string; hits: number }[];
  agents: { browser: number; bot: number; ai: number };
};

const dayLabel = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const regionName = (() => { try { const n = new Intl.DisplayNames(["pt-BR"], { type: "region" }); return (c: string) => n.of(c) || c; } catch { return (c: string) => c; } })();

function Kpi({ icon, label, value, sub, tone }: { icon: string; label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="kpi"><span className="kpi-ico" style={{ ["--c" as string]: tone || "var(--acc)" }}><Icon name={icon} size={18} /></span>
      <div><span className="muted small">{label}</span><b>{value}</b>{sub && <em className="muted small">{sub}</em>}</div></div>
  );
}
const Panel = ({ title, hint, children, wide }: { title: string; hint?: string; children: React.ReactNode; wide?: boolean }) => (
  <section className={`panel ${wide ? "wide" : ""}`}><header><h3>{title}</h3>{hint && <span className="muted small">{hint}</span>}</header>{children}</section>
);

export default function Analytics({ state }: { state: State }) {
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<Stats | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true; setStats(null); setErr("");
    api<Stats>(`/api/admin/analytics?days=${days}`).then((s) => live && setStats(s)).catch((e) => live && setErr(String(e.message)));
    return () => { live = false; };
  }, [days]);

  const storage = useMemo(() => {
    const byKind = new Map<string, number>();
    let total = 0, chunks = 0;
    for (const f of state.files) { byKind.set(f.kind, (byKind.get(f.kind) || 0) + f.size); total += f.size; chunks += f.chunks; }
    const uploads = new Map<string, number>();
    const start = Date.now() - 29 * 86400000;
    for (const f of state.files) if (+new Date(f.createdAt) >= start) { const d = f.createdAt.slice(0, 10); uploads.set(d, (uploads.get(d) || 0) + 1); }
    const up = Array.from({ length: 30 }, (_, i) => { const d = new Date(start + i * 86400000).toISOString().slice(0, 10); return { label: dayLabel(d), value: uploads.get(d) || 0, sub: `${dayLabel(d)} · uploads` }; });
    return {
      total, chunks, up,
      parts: [...byKind.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ name: kindLabel(k), value: v, color: KIND_COLOR[k] || "#6b7385" })),
      biggest: [...state.files].sort((a, b) => b.size - a.size).slice(0, 7).map((f) => ({ name: f.path, value: f.size })),
    };
  }, [state]);

  const t = stats?.totals;
  const errRate = t && t.hits ? (t.errors / t.hits) * 100 : 0;
  const status = stats ? stats.days.reduce((a, d) => ({ s2: a.s2 + d.s2, s3: a.s3 + d.s3, s4: a.s4 + d.s4, s5: a.s5 + d.s5 }), { s2: 0, s3: 0, s4: 0, s5: 0 }) : null;
  const ag = stats?.agents;

  return (
    <div className="analytics">
      <div className="page-head">
        <div><h2>Analytics</h2><p className="muted">Acessos ao CDN e uso do armazenamento</p></div>
        <div className="seg">{[7, 30, 90].map((d) => <button key={d} className={days === d ? "on" : ""} onClick={() => setDays(d)}>{d} dias</button>)}</div>
      </div>

      {stats && !stats.configured && (
        <div className="notice"><Icon name="alert" size={18} /><div><b>Contadores de acesso desligados.</b> Em serverless não há memória compartilhada: conecte um <b>Upstash Redis</b> (Vercel → Storage / Marketplace) e defina <code>UPSTASH_REDIS_REST_URL</code> e <code>UPSTASH_REDIS_REST_TOKEN</code>. Enquanto isso, os números abaixo vêm de memória volátil (por instância). As métricas de armazenamento são exatas.</div></div>
      )}
      {err && <div className="notice err"><Icon name="alert" size={18} /><div>{err}</div></div>}

      <div className="kpis">
        <Kpi icon="chart" label={`Requisições (${days}d)`} value={t ? fmtNum(t.hits) : "…"} sub={stats ? `${fmtNum(stats.days[stats.days.length - 1]?.hits || 0)} hoje` : undefined} />
        <Kpi icon="download" label="Banda servida" value={t ? fmtBytes(t.bytes) : "…"} tone="#3ecf8e" />
        <Kpi icon="alert" label="Taxa de erro" value={t ? `${errRate.toFixed(1)}%` : "…"} sub={t ? `${fmtNum(t.errors)} respostas 4xx/5xx` : undefined} tone={errRate > 5 ? "#ff5d6c" : "#f5b94a"} />
        <Kpi icon="file" label="Arquivos" value={fmtNum(state.files.length)} sub={`${fmtNum(storage.chunks)} chunks no GitHub`} tone="#c77dff" />
        <Kpi icon="database" label="Armazenado" value={fmtBytes(storage.total)} sub="criptografado" tone="#4dd0e1" />
      </div>

      <div className="grid-panels">
        <Panel title="Requisições por dia" wide hint="chegam ao servidor; respostas do cache da edge não entram">
          {stats ? <BarChart data={stats.days.map((d) => ({ label: dayLabel(d.date), value: d.hits, sub: `${dayLabel(d.date)} · ${fmtBytes(d.bytes)}` }))} /> : <div className="skeleton" />}
        </Panel>
        <Panel title="Banda por dia">
          {stats ? <BarChart color="#3ecf8e" format={fmtBytes} data={stats.days.map((d) => ({ label: dayLabel(d.date), value: d.bytes }))} height={170} /> : <div className="skeleton" />}
        </Panel>
        <Panel title="Hoje, por hora" hint="UTC">
          {stats ? <BarChart color="#c77dff" height={170} data={stats.hours.map((v, h) => ({ label: `${h}h`, value: v, sub: `${h}:00 UTC` }))} /> : <div className="skeleton" />}
        </Panel>
        <Panel title="Quem acessa">
          {ag ? <Donut center={fmtNum(ag.browser + ag.bot + ag.ai)} sub="acessos" parts={[{ name: "Navegadores", value: ag.browser, color: "#6d8dff" }, { name: "Bots / scripts", value: ag.bot, color: "#f5b94a" }, { name: "Agents de IA", value: ag.ai, color: "#c77dff" }]} /> : <div className="skeleton" />}
        </Panel>
        <Panel title="Códigos de resposta">
          {status ? <HBars rows={[{ name: "2xx · sucesso", value: status.s2 }, { name: "3xx · cache / redirect", value: status.s3 }, { name: "4xx · não encontrado", value: status.s4 }, { name: "5xx · erro do servidor", value: status.s5 }]} /> : <div className="skeleton" />}
        </Panel>
        <Panel title="Arquivos mais acessados" wide>
          {stats ? (stats.top.length ? (
            <table className="mini"><tbody>{stats.top.slice(0, 10).map((r) => (
              <tr key={r.path}><td><a href={urlOf(r.path)} target="_blank" rel="noreferrer" title={r.path}>{baseName(r.path)}</a><span className="muted small">{r.path.includes("/") ? r.path.slice(0, r.path.lastIndexOf("/")) : ""}</span></td><td className="num">{fmtNum(r.hits)}</td></tr>
            ))}</tbody></table>
          ) : <p className="muted small">Sem acessos no período.</p>) : <div className="skeleton" />}
        </Panel>
        <Panel title="Países">{stats ? <HBars rows={stats.countries.map((c) => ({ name: regionName(c.name), value: c.hits }))} color="#4dd0e1" /> : <div className="skeleton" />}</Panel>
        <Panel title="Origem (referer)">{stats ? <HBars rows={stats.referrers.map((c) => ({ name: c.name, value: c.hits }))} color="#ff9a4d" /> : <div className="skeleton" />}</Panel>
        <Panel title="Tipos mais servidos">{stats ? <HBars rows={stats.kinds.map((c) => ({ name: kindLabel(c.name), value: c.hits }))} color="#7bd88f" /> : <div className="skeleton" />}</Panel>
        <Panel title="Armazenamento por tipo">
          <Donut center={fmtBytes(storage.total)} sub="total" parts={storage.parts.slice(0, 7)} />
        </Panel>
        <Panel title="Maiores arquivos"><HBars rows={storage.biggest} format={fmtBytes} color="#6d8dff" empty="Nenhum arquivo ainda." /></Panel>
        <Panel title="Uploads (30 dias)" wide><BarChart color="#6d8dff" height={150} data={storage.up} /></Panel>
      </div>
    </div>
  );
}
