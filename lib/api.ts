import { GitHubError } from "./github";
import { DecryptError } from "./crypto";

const NO_STORE = { "Cache-Control": "no-store" };

export function ok(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: NO_STORE });
}

/** Mensagens de validação (pt-BR) viram 400; falhas do GitHub/cripto viram 502/500 sem vazar detalhes demais. */
export function fail(e: unknown): Response {
  if (e instanceof GitHubError) return Response.json({ error: `GitHub: ${e.message}` }, { status: e.status === 401 || e.status === 403 ? 502 : 502, headers: NO_STORE });
  if (e instanceof DecryptError) return Response.json({ error: e.message }, { status: 500, headers: NO_STORE });
  const msg = e instanceof Error ? e.message : String(e);
  const isConfig = /Variável de ambiente ausente|não configurada/i.test(msg);
  return Response.json({ error: msg }, { status: isConfig ? 500 : 400, headers: NO_STORE });
}
