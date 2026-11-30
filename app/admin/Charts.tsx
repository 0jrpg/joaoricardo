"use client";
import { useState } from "react";
import { fmtBytes, fmtNum } from "./util";

/** Gráficos em SVG puro (sem biblioteca): barras diárias, rosca e barras horizontais. */

export function BarChart({ data, format = fmtNum, color = "var(--acc)", height = 190 }: {
  data: { label: string; value: number; sub?: string }[]; format?: (n: number) => string; color?: string; height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 720, padL = 8, padB = 22, padT = 10;
  const max = Math.max(1, ...data.map((d) => d.value));
  const nice = (() => { const p = 10 ** Math.floor(Math.log10(max)); const m = max / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; })();
  const bw = (W - padL * 2) / Math.max(data.length, 1);
  const h = height - padB - padT;
  const every = Math.ceil(data.length / 8);
  const sel = hover !== null ? data[hover] : null;
  return (
    <div className="chart" style={{ position: "relative" }}>
      <svg viewBox={`0 0 ${W} ${height}`} width="100%" role="img" onMouseLeave={() => setHover(null)}>
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padL} y1={padT + h * (1 - t)} y2={padT + h * (1 - t)} className="grid" />
          </g>
        ))}
        {data.map((d, i) => {
          const bh = (d.value / nice) * h;
          return (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <rect x={padL + i * bw} y={padT} width={bw} height={h + padB} fill="transparent" />
              <rect x={padL + i * bw + bw * 0.14} y={padT + h - bh} width={Math.max(bw * 0.72, 1)} height={Math.max(bh, d.value ? 2 : 0)} rx={Math.min(4, bw * 0.2)} fill={color} opacity={hover === null || hover === i ? 1 : 0.45} />
              {i % every === 0 && <text x={padL + i * bw + bw / 2} y={height - 6} textAnchor="middle" className="axis">{d.label}</text>}
            </g>
          );
        })}
      </svg>
      {sel && (
        <div className="tip" style={{ left: `${((padL + (hover! + 0.5) * bw) / W) * 100}%` }}>
          <b>{format(sel.value)}</b><span>{sel.sub ?? sel.label}</span>
        </div>
      )}
    </div>
  );
}

export function Donut({ parts, center, sub }: { parts: { name: string; value: number; color: string }[]; center: string; sub: string }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  const R = 54, C = 2 * Math.PI * R;
  let off = 0;
  return (
    <div className="donut">
      <svg viewBox="0 0 140 140" width="140" height="140">
        <circle cx="70" cy="70" r={R} fill="none" className="ring" strokeWidth="16" />
        {total > 0 && parts.filter((p) => p.value > 0).map((p) => {
          const len = (p.value / total) * C;
          const el = <circle key={p.name} cx="70" cy="70" r={R} fill="none" stroke={p.color} strokeWidth="16" strokeDasharray={`${Math.max(len - 1.5, 0.5)} ${C}`} strokeDashoffset={-off} transform="rotate(-90 70 70)" />;
          off += len;
          return el;
        })}
        <text x="70" y="68" textAnchor="middle" className="donut-n">{center}</text>
        <text x="70" y="86" textAnchor="middle" className="axis">{sub}</text>
      </svg>
      <ul className="legend">
        {parts.filter((p) => p.value > 0).map((p) => (
          <li key={p.name}><i style={{ background: p.color }} />{p.name}<span>{total ? Math.round((p.value / total) * 100) : 0}%</span></li>
        ))}
      </ul>
    </div>
  );
}

export function HBars({ rows, format = fmtNum, color = "var(--acc)", empty = "Sem dados no período." }: {
  rows: { name: string; value: number; hint?: string }[]; format?: (n: number) => string; color?: string; empty?: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="muted small">{empty}</p>;
  return (
    <ul className="hbars">
      {rows.map((r) => (
        <li key={r.name} title={r.name}>
          <div className="hb-top"><span className="hb-name">{r.name}</span><span className="hb-val">{format(r.value)}</span></div>
          <div className="hb-track"><div style={{ width: `${(r.value / max) * 100}%`, background: color }} /></div>
        </li>
      ))}
    </ul>
  );
}

export { fmtBytes };
