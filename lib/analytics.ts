/**
 * Analytics de acessos. Em serverless não existe memória compartilhada, então
 * os contadores ficam no Upstash Redis (REST, sem dependências) — ligue pelo
 * Marketplace da Vercel. Sem Redis configurado, cai num contador em memória
 * (por instância, volátil) e o painel avisa.
 *
 * Tudo é agregado por dia (hash `d:AAAA-MM-DD`) + ranking de arquivos
 * (`t:AAAA-MM-DD`). Cada acesso vira UM comando EVAL (atômico, 1 ida e volta).
 */
import { kindFor } from "./mime";

const TTL = 60 * 60 * 24 * 120;

function redisConf(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}
export const analyticsConfigured = () => !!redisConf();

export type Hit = { path: string; status: number; bytes: number; method: string; country?: string; referer?: string; ua?: string; kind?: string };

export function classifyAgent(ua = ""): "ai" | "bot" | "browser" {
  if (/GPTBot|ChatGPT|OAI-SearchBot|ClaudeBot|Claude-User|Claude-Web|anthropic|PerplexityBot|Perplexity-User|Google-Extended|Gemini|CCBot|Bytespider|cohere|MistralAI|Applebot-Extended|meta-externalagent|YouBot|Amazonbot/i.test(ua)) return "ai";
  if (/bot|crawl|spider|slurp|curl|wget|python|requests|axios|node-fetch|undici|go-http|java\/|okhttp|libwww|httpclient|headless|postman|insomnia|scrapy|monitor|uptime|preview|facebookexternalhit|embedly/i.test(ua) || !ua) return "bot";
  return "browser";
}

const day = (d = new Date()) => d.toISOString().slice(0, 10);
const LUA = `local ttl=ARGV[1]
redis.call('ZINCRBY',KEYS[2],1,ARGV[2])
for i=3,#ARGV,2 do redis.call('HINCRBY',KEYS[1],ARGV[i],ARGV[i+1]) end
redis.call('EXPIRE',KEYS[1],ttl) redis.call('EXPIRE',KEYS[2],ttl)`;

/* memória (fallback) */
const mem = { d: new Map<string, Map<string, number>>(), t: new Map<string, Map<string, number>>() };
const bump = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) || 0) + n);

function fieldsFor(h: Hit): [string, number][] {
  const f: [string, number][] = [["hits", 1], ["bytes", h.bytes]];
  f.push([`s${Math.floor(h.status / 100)}xx`, 1]);
  f.push([`hr:${String(new Date().getUTCHours()).padStart(2, "0")}`, 1]);
  f.push([`ua:${classifyAgent(h.ua)}`, 1]);
  if (h.kind) f.push([`k:${h.kind}`, 1]);
  if (h.country && /^[A-Z]{2}$/.test(h.country)) f.push([`c:${h.country}`, 1]);
  if (h.referer) {
    try {
      const host = new URL(h.referer).host.slice(0, 60);
      if (host) f.push([`r:${host}`, 1]);
    } catch { /* ignora */ }
  } else f.push(["r:(direto)", 1]);
  return f;
}

/** Nunca lança e nunca demora demais: analytics não pode derrubar o CDN. */
export async function track(h: Hit): Promise<void> {
  try {
    const d = day();
    const fields = fieldsFor(h);
    const member = h.status < 400 ? h.path.slice(0, 300) : null;
    const rc = redisConf();
    if (!rc) {
      const dm = mem.d.get(d) ?? new Map(); mem.d.set(d, dm);
      for (const [k, v] of fields) bump(dm, k, v);
      if (member) { const tm = mem.t.get(d) ?? new Map(); mem.t.set(d, tm); bump(tm, member); }
      if (mem.d.size > 100) mem.d.delete(mem.d.keys().next().value!);
      return;
    }
    await fetch(rc.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${rc.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(["EVAL", LUA, "2", `d:${d}`, `t:${d}`, String(TTL), member ?? "(erro)", ...fields.flatMap(([k, v]) => [k, String(v)])]),
      signal: AbortSignal.timeout(1500),
    });
  } catch { /* ignora */ }
}

export type DayStats = { date: string; hits: number; bytes: number; s2: number; s3: number; s4: number; s5: number };
export type Stats = {
  configured: boolean;
  days: DayStats[];
  hours: number[];
  totals: { hits: number; bytes: number; errors: number };
  top: { path: string; hits: number }[];
  countries: { name: string; hits: number }[];
  referrers: { name: string; hits: number }[];
  agents: { browser: number; bot: number; ai: number };
  kinds: { name: string; hits: number }[];
};

const flat = (a: unknown): [string, string][] => {
  const out: [string, string][] = [];
  if (Array.isArray(a)) for (let i = 0; i + 1 < a.length; i += 2) out.push([String(a[i]), String(a[i + 1])]);
  return out;
};

export async function getStats(days: number): Promise<Stats> {
  const n = Math.min(Math.max(days, 1), 120);
  const dates = Array.from({ length: n }, (_, i) => day(new Date(Date.now() - (n - 1 - i) * 86400000)));
  const rc = redisConf();
  let hashes: [string, string][][] = [];
  let tops: [string, string][][] = [];

  if (rc) {
    try {
      const cmds = [...dates.map((d) => ["HGETALL", `d:${d}`]), ...dates.map((d) => ["ZREVRANGE", `t:${d}`, "0", "49", "WITHSCORES"])];
      const res = await fetch(`${rc.url}/pipeline`, {
        method: "POST", headers: { Authorization: `Bearer ${rc.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(cmds), signal: AbortSignal.timeout(8000), cache: "no-store",
      });
      const data = (await res.json()) as { result?: unknown }[];
      hashes = dates.map((_, i) => flat(data[i]?.result));
      tops = dates.map((_, i) => flat(data[n + i]?.result));
    } catch { /* devolve zerado */ }
  } else {
    hashes = dates.map((d) => [...(mem.d.get(d) ?? [])].map(([k, v]) => [k, String(v)] as [string, string]));
    tops = dates.map((d) => [...(mem.t.get(d) ?? [])].map(([k, v]) => [k, String(v)] as [string, string]));
  }

  const sum = new Map<string, number>();
  const topMap = new Map<string, number>();
  const hours = Array(24).fill(0) as number[];
  const todayIdx = dates.length - 1;
  const out: DayStats[] = dates.map((date, i) => {
    const h = new Map(hashes[i] ?? []);
    const g = (k: string) => Number(h.get(k) ?? 0);
    for (const [k, v] of h) {
      if (k === "bytes" || k === "hits" || /^s\dxx$/.test(k) || k.startsWith("c:") || k.startsWith("r:") || k.startsWith("k:") || k.startsWith("ua:")) sum.set(k, (sum.get(k) || 0) + Number(v));
      if (i === todayIdx && k.startsWith("hr:")) hours[Number(k.slice(3))] = Number(v);
    }
    for (const [p, s] of tops[i] ?? []) topMap.set(p, (topMap.get(p) || 0) + Number(s));
    return { date, hits: g("hits"), bytes: g("bytes"), s2: g("s2xx"), s3: g("s3xx"), s4: g("s4xx"), s5: g("s5xx") };
  });

  const rank = (prefix: string, limit = 8) =>
    [...sum.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => ({ name: k.slice(prefix.length), hits: v })).sort((a, b) => b.hits - a.hits).slice(0, limit);

  return {
    configured: !!rc, days: out, hours,
    totals: { hits: sum.get("hits") || 0, bytes: sum.get("bytes") || 0, errors: (sum.get("s4xx") || 0) + (sum.get("s5xx") || 0) },
    top: [...topMap.entries()].map(([path, hits]) => ({ path, hits })).sort((a, b) => b.hits - a.hits).slice(0, 15),
    countries: rank("c:"), referrers: rank("r:"), kinds: rank("k:", 12),
    agents: { browser: sum.get("ua:browser") || 0, bot: sum.get("ua:bot") || 0, ai: sum.get("ua:ai") || 0 },
  };
}

export { kindFor };
