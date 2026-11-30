"use client";
import { useEffect, useState } from "react";
import { api, post, type State } from "./api";
import { Icon, fmtBytes, fmtNum } from "./util";

type Status = { files: number; folders: number; bytes: number; chunks: number; encryptedBytes: number; legacy: number; updatedAt: string };

export default function System({ state, toast, onRefresh }: { state: State; toast: (m: string, k?: "ok" | "err") => void; onRefresh: () => Promise<void> }) {
  const [st, setSt] = useState<Status | null>(null);
  const [busy, setBusy] = useState("");
  const load = () => api<Status>("/api/admin/maintenance").then(setSt).catch((e) => toast(e.message, "err"));
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const s = state.system, l = state.limits;
  const origin = typeof location !== "undefined" ? location.origin : "";

  const migrate = async () => {
    setBusy("migrate");
    try {
      let total = 0, stalls = 0, remaining = st?.legacy ?? 1;
      while (remaining > 0 && stalls < 2) {
        const r = await post<{ migrated: number; remaining: number; failed: string[] }>("/api/admin/maintenance", { action: "migrate" });
        total += r.migrated; stalls = r.migrated === 0 ? stalls + 1 : 0; remaining = r.remaining;
        if (r.failed.length) toast(`${r.failed.length} arquivo(s) falharam e foram mantidos.`, "err");
      }
      toast(`${total} arquivo(s) criptografados e movidos para o cofre.`); await onRefresh(); await load();
    } catch (e) { toast(e instanceof Error ? e.message : String(e), "err"); } finally { setBusy(""); }
  };
  const reindex = async () => {
    setBusy("reindex");
    try { const r = await post<{ recovered: number; skipped: number }>("/api/admin/maintenance", { action: "reindex" }); toast(`Catálogo reconstruído: ${r.recovered} arquivo(s)${r.skipped ? `, ${r.skipped} ignorado(s)` : ""}.`); await onRefresh(); await load(); }
    catch (e) { toast(e instanceof Error ? e.message : String(e), "err"); } finally { setBusy(""); }
  };

  const ex = [
    ["Arquivo original", `${origin}/pasta/arquivo.docx`], ["Texto puro", `${origin}/pasta/arquivo.docx?view=text`], ["Markdown", `${origin}/pasta/arquivo.docx?view=md`],
    ["JSON estruturado", `${origin}/pasta/planilha.xlsx?view=json`], ["CSV de uma aba", `${origin}/pasta/planilha.xlsx?view=csv&sheet=Vendas`], ["Metadados", `${origin}/pasta/arquivo.pdf?view=meta`],
  ];

  return (
    <div className="system">
      <div className="page-head"><div><h2>Sistema</h2><p className="muted">Cofre criptografado, manutenção e integração</p></div></div>
      <div className="grid-panels two">
        <section className="panel"><header><h3><Icon name="shield" size={16} /> Criptografia</h3></header>
          <dl className="info">
            <dt>Algoritmo</dt><dd>AES-256-GCM, chave própria por arquivo (HKDF)</dd>
            <dt>Impressão da chave</dt><dd><code>{s.keyFingerprint || "—"}</code> <span className="muted small">confira se bate entre ambientes</span></dd>
            <dt>Chunks</dt><dd>{fmtBytes(l.chunkSize)} (até {fmtBytes(l.largeFileThreshold)}) · {fmtBytes(l.largeChunkSize)} acima disso</dd>
            <dt>Tamanho máximo</dt><dd>{fmtBytes(l.maxFileSize)} por arquivo</dd>
            <dt>Integridade</dt><dd>cada chunk é autenticado e amarrado à sua posição</dd>
          </dl>
          <div className="notice warn small"><Icon name="alert" size={16} /><div><b>Guarde a VAULT_KEY em lugar seguro.</b> Sem ela os arquivos no GitHub não podem ser recuperados — nem por você.</div></div>
        </section>
        <section className="panel"><header><h3><Icon name="database" size={16} /> Repositório</h3></header>
          <dl className="info">
            <dt>Repositório</dt><dd><a href={`https://github.com/${s.owner}/${s.repo}`} target="_blank" rel="noreferrer">{s.owner}/{s.repo}</a> <span className="muted">@{s.branch}</span></dd>
            <dt>Pasta do cofre</dt><dd><code>{s.vaultRoot}/</code></dd>
            <dt>Arquivos</dt><dd>{st ? `${fmtNum(st.files)} em ${fmtNum(st.folders)} pasta(s)` : "…"}</dd>
            <dt>Chunks no GitHub</dt><dd>{st ? fmtNum(st.chunks) : "…"}</dd>
            <dt>Ocupação cifrada</dt><dd>{st ? `${fmtBytes(st.encryptedBytes)} (conteúdo: ${fmtBytes(st.bytes)})` : "…"}</dd>
          </dl>
        </section>

        <section className="panel"><header><h3>Arquivos antigos em texto puro</h3></header>
          {st && st.legacy > 0 ? (
            <>
              <div className="notice warn small"><Icon name="alert" size={16} /><div><b>{fmtNum(st.legacy)} arquivo(s)</b> da pasta antiga ainda estão <b>sem criptografia</b> no GitHub (e continuam sendo servidos).</div></div>
              <p className="muted small">A migração cifra cada um, divide em chunks, grava no cofre e apaga o original — com o mesmo caminho de URL. Se o repositório é público, o texto antigo continua no <em>histórico</em> do Git; para apagá-lo de vez é preciso reescrever o histórico ou usar um repositório novo.</p>
              <button className="btn primary" disabled={!!busy} onClick={migrate}>{busy === "migrate" ? <><span className="spin" />Migrando…</> : <><Icon name="lock" size={16} />Criptografar e migrar tudo</>}</button>
            </>
          ) : <p className="ok-line"><Icon name="check" size={16} />{st ? "Nenhum arquivo em texto puro. Tudo no cofre." : "Verificando…"}</p>}
        </section>
        <section className="panel"><header><h3>Recuperação</h3></header>
          <p className="muted small">Se o catálogo (<code>index.enc</code>) se perder ou for alterado por fora, reconstrua-o a partir dos manifestos cifrados de cada arquivo.</p>
          <button className="btn" disabled={!!busy} onClick={reindex}>{busy === "reindex" ? <><span className="spin" />Reindexando…</> : <><Icon name="refresh" size={16} />Reconstruir catálogo</>}</button>
        </section>

        <section className="panel wide"><header><h3>Integração: leitura por agents e outros sites</h3><span className="muted small">sem login, via ?view=</span></header>
          <p className="muted small">Qualquer arquivo pode ser lido como texto, Markdown, JSON estruturado ou CSV, e toda resposta traz <code>Link: rel="alternate"</code> e <code>X-Content-Views</code> indicando o que está disponível. CORS liberado (<code>*</code>), com suporte a <code>Range</code> e <code>ETag</code>.</p>
          <ul className="links">{ex.map(([a, b]) => <li key={a}><span className="l-name">{a}</span><code>{b}</code></li>)}</ul>
          <p className="muted small">Formatos com visualização: docx · xlsx · pptx · odt · ods · odp · rtf · epub · ipynb · csv/tsv · zip · texto e código em geral. PDF e mídia: arquivo original + metadados (?view=meta).</p>
        </section>
      </div>
    </div>
  );
}
