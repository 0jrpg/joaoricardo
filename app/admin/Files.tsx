"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, post, type FileItem, type State } from "./api";
import { collectDropped } from "./upload";
import { Icon, KIND_COLOR, ago, baseName, copyText, encodePath, extOf, fmtBytes, fmtDate, fmtNum, joinPath, kindIcon, kindLabel, parentOf, urlOf } from "./util";

type FolderRow = { type: "folder"; path: string; name: string; count: number; size: number };
type FileRow = { type: "file"; path: string; name: string; file: FileItem };
type Row = FolderRow | FileRow;
type Modal =
  | { t: "move"; sources: string[] }
  | { t: "delete"; paths: string[] }
  | { t: "rename"; path: string }
  | { t: "mkdir" }
  | { t: "conflict"; sources: string[]; dest: string; message: string }
  | null;
type SortKey = "name" | "size" | "date" | "type";

const ancestors = (p: string) => { const parts = p.split("/"); return parts.map((_, i) => parts.slice(0, i + 1).join("/")); };
const MIME_DND = "application/x-cdn-paths";

export default function Files({ state, search, onRefresh, toast, startUploads }: {
  state: State; search: string; onRefresh: () => Promise<void>; toast: (m: string, k?: "ok" | "err") => void;
  startUploads: (items: { file: File; path: string }[]) => void;
}) {
  const [cwd, setCwd] = useState("");
  const [view, setView] = useState<"list" | "grid">("list");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [last, setLast] = useState<number | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [busy, setBusy] = useState("");
  const [osDrag, setOsDrag] = useState(false);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);

  /* ---------- modelo: pastas, estatísticas, linhas visíveis ---------- */
  const model = useMemo(() => {
    const folders = new Set<string>();
    for (const f of state.folders) ancestors(f).forEach((a) => folders.add(a));
    const stats = new Map<string, { count: number; size: number }>();
    for (const f of state.files) {
      let d = parentOf(f.path);
      if (d) ancestors(d).forEach((a) => folders.add(a));
      while (d) { const s = stats.get(d) ?? { count: 0, size: 0 }; s.count++; s.size += f.size; stats.set(d, s); d = parentOf(d); }
    }
    return { folders, stats };
  }, [state]);

  useEffect(() => { if (cwd && !model.folders.has(cwd)) setCwd(""); }, [model, cwd]);

  const rows: Row[] = useMemo(() => {
    const q = search.trim().toLowerCase();
    let out: Row[] = [];
    if (q) {
      for (const f of state.files) if (f.path.toLowerCase().includes(q)) out.push({ type: "file", path: f.path, name: f.path, file: f });
      for (const p of model.folders) if (baseName(p).toLowerCase().includes(q)) { const s = model.stats.get(p) ?? { count: 0, size: 0 }; out.push({ type: "folder", path: p, name: p, ...s }); }
    } else {
      for (const p of model.folders) if (parentOf(p) === cwd) { const s = model.stats.get(p) ?? { count: 0, size: 0 }; out.push({ type: "folder", path: p, name: baseName(p), ...s }); }
      for (const f of state.files) if (parentOf(f.path) === cwd) out.push({ type: "file", path: f.path, name: baseName(f.path), file: f });
    }
    const val = (r: Row): string | number =>
      sort.key === "name" ? r.name.toLowerCase() : sort.key === "size" ? (r.type === "file" ? r.file.size : r.size) : sort.key === "date" ? (r.type === "file" ? +new Date(r.file.updatedAt) : 0) : r.type === "file" ? r.file.kind : "";
    out.sort((a, b) => {
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      const x = val(a), y = val(b);
      const c = typeof x === "number" ? x - (y as number) : String(x).localeCompare(String(y), "pt-BR", { numeric: true });
      return (c || a.name.localeCompare(b.name, "pt-BR", { numeric: true })) * sort.dir;
    });
    return out;
  }, [state, model, cwd, search, sort]);

  const byPath = useMemo(() => new Map(state.files.map((f) => [f.path, f])), [state]);
  const selFiles = useMemo(() => {
    if (!sel.size) return [];
    const list = [...sel];
    return state.files.filter((f) => list.some((s) => f.path === s || f.path.startsWith(s + "/")));
  }, [sel, state]);
  const selSize = selFiles.reduce((s, f) => s + f.size, 0);
  const detailFile = detail ? byPath.get(detail) ?? null : null;

  useEffect(() => { setSel((s) => { const next = new Set([...s].filter((p) => byPath.has(p) || model.folders.has(p))); return next.size === s.size ? s : next; }); }, [byPath, model]);

  /* ---------- seleção ---------- */
  const toggle = useCallback((i: number, e?: { shiftKey?: boolean }) => {
    const r = rows[i]; if (!r) return;
    setSel((prev) => {
      const next = new Set(prev);
      if (e?.shiftKey && last !== null) {
        const [a, b] = [Math.min(last, i), Math.max(last, i)];
        const on = !prev.has(r.path);
        for (let k = a; k <= b; k++) on ? next.add(rows[k].path) : next.delete(rows[k].path);
      } else next.has(r.path) ? next.delete(r.path) : next.add(r.path);
      return next;
    });
    setLast(i);
  }, [rows, last]);
  const allSelected = rows.length > 0 && rows.every((r) => sel.has(r.path));
  const toggleAll = () => setSel(allSelected ? new Set() : new Set(rows.map((r) => r.path)));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if ((tag === "INPUT" && (e.target as HTMLInputElement).type !== "checkbox") || tag === "TEXTAREA" || tag === "SELECT" || modal) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") { e.preventDefault(); setSel(new Set(rows.map((r) => r.path))); }
      else if (e.key === "Escape") { if (detail) setDetail(null); else setSel(new Set()); }
      else if ((e.key === "Delete" || e.key === "Backspace") && sel.size) { e.preventDefault(); setModal({ t: "delete", paths: [...sel] }); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rows, sel, modal, detail]);

  /* ---------- ações ---------- */
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try { await fn(); } catch (e) { toast(e instanceof Error ? e.message : String(e), "err"); } finally { setBusy(""); }
  };

  const doMove = (sources: string[], dest: string, onConflict: "fail" | "rename" = "fail") =>
    run("Movendo…", async () => {
      try {
        const r = await post<{ moved: number; renamed: unknown[] }>("/api/admin/files", { action: "move", sources, dest, onConflict });
        toast(`${r.moved} arquivo(s) movido(s)${r.renamed.length ? `, ${r.renamed.length} renomeado(s) por conflito` : ""}.`);
        setSel(new Set()); setModal(null); await onRefresh();
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        if (/Já existe/.test(m) && onConflict === "fail") setModal({ t: "conflict", sources, dest, message: m });
        else throw e;
      }
    });

  const doDelete = (paths: string[]) =>
    run("Excluindo…", async () => {
      const r = await post<{ files: number }>("/api/admin/files", { action: "delete", paths });
      toast(`${r.files} arquivo(s) excluído(s).`); setSel(new Set()); setModal(null); setDetail(null); await onRefresh();
    });

  const doRename = (from: string, to: string) =>
    run("Renomeando…", async () => { await post("/api/admin/files", { action: "rename", from, to }); toast("Renomeado."); setModal(null); setSel(new Set()); await onRefresh(); });

  const doMkdir = (path: string) =>
    run("Criando pasta…", async () => { await post("/api/admin/files", { action: "mkdir", path }); toast("Pasta criada."); setModal(null); setCwd(path); await onRefresh(); });

  const copyLinks = async (paths: string[]) => {
    const files = state.files.filter((f) => paths.some((p) => f.path === p || f.path.startsWith(p + "/")));
    await copyText(files.map((f) => location.origin + urlOf(f.path)).join("\n"));
    toast(`${files.length} link(s) copiado(s).`);
  };

  /* ---------- upload (botões e arrastar do sistema) ---------- */
  const pick = (list: FileList | null, folder: boolean) => {
    if (!list?.length) return;
    startUploads(Array.from(list).map((file) => ({ file, path: joinPath(cwd, folder ? (file as any).webkitRelativePath || file.name : file.name) })));
    if (fileInput.current) fileInput.current.value = "";
    if (dirInput.current) dirInput.current.value = "";
  };
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  const onDragEnter = (e: React.DragEvent) => { if (hasFiles(e)) { dragDepth.current++; setOsDrag(true); } };
  const onDragLeave = (e: React.DragEvent) => { if (hasFiles(e) && --dragDepth.current <= 0) { dragDepth.current = 0; setOsDrag(false); } };
  const onDrop = async (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth.current = 0; setOsDrag(false);
    const items = await collectDropped(e.dataTransfer);
    if (items.length) startUploads(items.map((i) => ({ file: i.file, path: joinPath(cwd, i.path) })));
  };

  /* ---------- arrastar para mover ---------- */
  const dragStart = (e: React.DragEvent, r: Row) => {
    const paths = sel.has(r.path) ? [...sel] : [r.path];
    if (!sel.has(r.path)) setSel(new Set([r.path]));
    e.dataTransfer.setData(MIME_DND, JSON.stringify(paths));
    e.dataTransfer.effectAllowed = "move";
  };
  const dropMove = (e: React.DragEvent, dest: string) => {
    const raw = e.dataTransfer.getData(MIME_DND);
    setDropOn(null);
    if (!raw) return;
    e.preventDefault(); e.stopPropagation();
    const paths = (JSON.parse(raw) as string[]).filter((p) => parentOf(p) !== dest && p !== dest && !dest.startsWith(p + "/"));
    if (paths.length) void doMove(paths, dest);
  };
  const dropProps = (dest: string) => ({
    onDragOver: (e: React.DragEvent) => { if (Array.from(e.dataTransfer.types).includes(MIME_DND)) { e.preventDefault(); setDropOn(dest); } },
    onDragLeave: () => setDropOn((d) => (d === dest ? null : d)),
    onDrop: (e: React.DragEvent) => dropMove(e, dest),
  });

  const crumbs = cwd ? ancestors(cwd) : [];
  const SortTh = ({ k, children, cls }: { k: SortKey; children: string; cls?: string }) => (
    <button className={`th ${cls ?? ""} ${sort.key === k ? "on" : ""}`} onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : 1 }))}>
      {children}{sort.key === k && <span>{sort.dir === 1 ? "↑" : "↓"}</span>}
    </button>
  );

  return (
    <div className="files" onDragEnter={onDragEnter} onDragLeave={onDragLeave} onDragOver={(e) => hasFiles(e) && e.preventDefault()} onDrop={onDrop}>
      <div className="toolbar">
        <nav className="crumbs">
          <button className={`crumb ${dropOn === "" ? "drop" : ""}`} onClick={() => setCwd("")} {...dropProps("")}><Icon name="database" size={15} />Raiz</button>
          {crumbs.map((c) => (
            <span key={c} className="crumb-wrap"><Icon name="chevron" size={14} className="muted" />
              <button className={`crumb ${dropOn === c ? "drop" : ""}`} onClick={() => setCwd(c)} {...dropProps(c)}>{baseName(c)}</button>
            </span>
          ))}
          {search && <span className="chip">Busca: “{search}”</span>}
        </nav>
        <div className="tools">
          <select className="select" value={`${sort.key}:${sort.dir}`} onChange={(e) => { const [key, dir] = e.target.value.split(":"); setSort({ key: key as SortKey, dir: Number(dir) as 1 | -1 }); }}>
            <option value="name:1">Nome A–Z</option><option value="name:-1">Nome Z–A</option><option value="date:-1">Mais recentes</option>
            <option value="date:1">Mais antigos</option><option value="size:-1">Maiores</option><option value="size:1">Menores</option><option value="type:1">Tipo</option>
          </select>
          <div className="seg">
            <button className={view === "list" ? "on" : ""} onClick={() => setView("list")} title="Lista"><Icon name="list" size={16} /></button>
            <button className={view === "grid" ? "on" : ""} onClick={() => setView("grid")} title="Grade"><Icon name="grid" size={16} /></button>
          </div>
          <button className="btn" onClick={() => setModal({ t: "mkdir" })}><Icon name="folderPlus" size={16} />Nova pasta</button>
          <button className="btn" onClick={() => dirInput.current?.click()}><Icon name="folder" size={16} />Enviar pasta</button>
          <button className="btn primary" onClick={() => fileInput.current?.click()}><Icon name="upload" size={16} />Enviar arquivos</button>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => pick(e.target.files, false)} />
          <input ref={dirInput} type="file" multiple hidden {...({ webkitdirectory: "", directory: "" } as Record<string, string>)} onChange={(e) => pick(e.target.files, true)} />
        </div>
      </div>

      {sel.size > 0 && (
        <div className="bulk">
          <button className="icon-btn" onClick={() => setSel(new Set())} title="Limpar seleção (Esc)"><Icon name="x" size={16} /></button>
          <b>{sel.size} selecionado{sel.size > 1 ? "s" : ""}</b>
          <span className="muted">{fmtNum(selFiles.length)} arquivo(s) · {fmtBytes(selSize)}</span>
          <span className="sp" />
          <button className="btn" onClick={() => copyLinks([...sel])}><Icon name="link" size={16} />Copiar links</button>
          {sel.size === 1 && <button className="btn" onClick={() => setModal({ t: "rename", path: [...sel][0] })}><Icon name="edit" size={16} />Renomear</button>}
          <button className="btn" onClick={() => setModal({ t: "move", sources: [...sel] })}><Icon name="move" size={16} />Mover</button>
          <button className="btn danger" onClick={() => setModal({ t: "delete", paths: [...sel] })}><Icon name="trash" size={16} />Excluir</button>
        </div>
      )}

      {view === "list" ? (
        <div className="table">
          <div className="thead">
            <label className="chk"><input type="checkbox" checked={allSelected} onChange={toggleAll} /><i /></label>
            <SortTh k="name" cls="c-name">Nome</SortTh><SortTh k="type" cls="c-type">Tipo</SortTh>
            <SortTh k="size" cls="c-size">Tamanho</SortTh><span className="th c-chunks">Chunks</span><SortTh k="date" cls="c-date">Modificado</SortTh>
          </div>
          {rows.map((r, i) => (
            <div key={r.path} className={`row ${sel.has(r.path) ? "sel" : ""} ${r.type === "folder" && dropOn === r.path ? "drop" : ""} ${detail === r.path ? "open" : ""}`}
              draggable onDragStart={(e) => dragStart(e, r)} {...(r.type === "folder" ? dropProps(r.path) : {})}
              onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) toggle(i, e); else r.type === "folder" ? (setCwd(r.path), setSel(new Set())) : setDetail(r.path); }}>
              <label className="chk" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.has(r.path)} onChange={() => {}} onClick={(e) => toggle(i, e)} /><i /></label>
              <div className="c-name name">
                <span className="ico" style={{ color: r.type === "folder" ? "#ffcf6b" : KIND_COLOR[r.file.kind] }}><Icon name={r.type === "folder" ? "folder" : kindIcon(r.file.kind)} size={20} /></span>
                <span className="nm">{r.name}</span>
              </div>
              <span className="c-type">{r.type === "folder" ? `${fmtNum(r.count)} item(ns)` : <em className="tag" style={{ ["--c" as string]: KIND_COLOR[r.file.kind] }}>{extOf(r.path) || kindLabel(r.file.kind)}</em>}</span>
              <span className="c-size">{fmtBytes(r.type === "folder" ? r.size : r.file.size)}</span>
              <span className="c-chunks muted">{r.type === "file" ? r.file.chunks : "—"}</span>
              <span className="c-date muted" title={r.type === "file" ? fmtDate(r.file.updatedAt) : ""}>{r.type === "file" ? ago(r.file.updatedAt) : ""}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid">
          {rows.map((r, i) => (
            <div key={r.path} className={`card ${sel.has(r.path) ? "sel" : ""} ${r.type === "folder" && dropOn === r.path ? "drop" : ""}`} draggable onDragStart={(e) => dragStart(e, r)} {...(r.type === "folder" ? dropProps(r.path) : {})}
              onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) toggle(i, e); else r.type === "folder" ? (setCwd(r.path), setSel(new Set())) : setDetail(r.path); }}>
              <label className="chk" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={sel.has(r.path)} onChange={() => {}} onClick={(e) => toggle(i, e)} /><i /></label>
              <div className="thumb">
                {r.type === "file" && r.file.kind === "image" && r.file.size < 8e6 ? <img loading="lazy" alt="" src={`${urlOf(r.path)}?v=${r.file.etag}`} />
                  : <span style={{ color: r.type === "folder" ? "#ffcf6b" : KIND_COLOR[r.file.kind] }}><Icon name={r.type === "folder" ? "folder" : kindIcon(r.file.kind)} size={38} /></span>}
              </div>
              <div className="cap"><span className="nm">{r.name}</span><span className="muted small">{r.type === "folder" ? `${fmtNum(r.count)} item(ns)` : fmtBytes(r.file.size)}</span></div>
            </div>
          ))}
        </div>
      )}

      {rows.length === 0 && (
        <div className="empty">
          <div className="empty-ico"><Icon name={search ? "search" : "upload"} size={30} /></div>
          <h3>{search ? "Nada encontrado" : cwd ? "Esta pasta está vazia" : "Seu CDN está vazio"}</h3>
          <p className="muted">{search ? "Tente outro termo de busca." : "Arraste arquivos ou pastas para cá, ou use “Enviar”. Tudo é criptografado antes de ir para o GitHub."}</p>
        </div>
      )}

      {osDrag && <div className="dropzone"><Icon name="upload" size={34} /><b>Solte para enviar</b><span>{cwd ? `para /${cwd}` : "para a raiz"} · arquivos e pastas</span></div>}
      {busy && <div className="busy"><span className="spin" />{busy}</div>}

      {detailFile && <Drawer file={detailFile} onClose={() => setDetail(null)} toast={toast}
        onMove={() => setModal({ t: "move", sources: [detailFile.path] })} onRename={() => setModal({ t: "rename", path: detailFile.path })} onDelete={() => setModal({ t: "delete", paths: [detailFile.path] })} />}

      {modal?.t === "move" && <MoveModal sources={modal.sources} folders={[...model.folders].sort((a, b) => a.localeCompare(b, "pt-BR"))} cwd={cwd} onClose={() => setModal(null)} onConfirm={(d) => doMove(modal.sources, d)} />}
      {modal?.t === "conflict" && (
        <Modal title="Conflito de nomes" onClose={() => setModal(null)}>
          <p>{modal.message}</p><p className="muted">Quer mover mesmo assim, renomeando automaticamente os repetidos (ex.: <code>nome (2).ext</code>)?</p>
          <div className="actions"><button className="btn" onClick={() => setModal(null)}>Cancelar</button><button className="btn primary" onClick={() => doMove(modal.sources, modal.dest, "rename")}>Mover e renomear</button></div>
        </Modal>
      )}
      {modal?.t === "delete" && <DeleteModal paths={modal.paths} files={state.files} onClose={() => setModal(null)} onConfirm={() => doDelete(modal.paths)} />}
      {modal?.t === "rename" && <TextModal title="Renomear" label="Novo nome (ou caminho completo)" initial={modal.path} confirm="Renomear" onClose={() => setModal(null)}
        onConfirm={(v) => doRename(modal.path, v.includes("/") ? v : joinPath(parentOf(modal.path), v))} />}
      {modal?.t === "mkdir" && <TextModal title="Nova pasta" label="Nome da pasta" initial="" confirm="Criar" onClose={() => setModal(null)} onConfirm={(v) => doMkdir(joinPath(cwd, v))} />}
    </div>
  );
}

/* ================================================================ drawer */

function Drawer({ file, onClose, onMove, onRename, onDelete, toast }: {
  file: FileItem; onClose: () => void; onMove: () => void; onRename: () => void; onDelete: () => void; toast: (m: string, k?: "ok" | "err") => void;
}) {
  const [meta, setMeta] = useState<any>(null);
  useEffect(() => {
    let live = true; setMeta(null);
    api(`${urlOf(file.path)}?view=meta&v=${file.etag}`).then((m) => live && setMeta(m)).catch(() => {});
    return () => { live = false; };
  }, [file.path, file.etag]);

  const url = `${urlOf(file.path)}?v=${file.etag}`;
  const htmlView = !!meta?.views?.html;
  const preview = (() => {
    if (file.kind === "image") return <img src={url} alt="" />;
    if (file.kind === "video") return <video src={url} controls preload="metadata" />;
    if (file.kind === "audio") return <audio src={url} controls preload="metadata" />;
    if (file.kind === "pdf") return <iframe title="prévia" src={url} />;
    if (htmlView) return <iframe title="prévia" sandbox="" src={`${urlOf(file.path)}?view=html&v=${file.etag}`} />;
    return <div className="no-prev"><Icon name={kindIcon(file.kind)} size={44} /><span>Sem prévia para este tipo</span></div>;
  })();

  const links: [string, string][] = [["Arquivo original", urlOf(file.path)], ["Baixar", `${urlOf(file.path)}?download=1`], ...Object.entries((meta?.views ?? {}) as Record<string, string>).map(([k, v]) => [`?view=${k}`, v.replace(location.origin, "")] as [string, string])];
  const copy = async (u: string) => { await copyText(location.origin + u); toast("Link copiado."); };

  return (
    <aside className="drawer">
      <header>
        <span className="ico" style={{ color: KIND_COLOR[file.kind] }}><Icon name={kindIcon(file.kind)} size={22} /></span>
        <div className="d-title"><b title={file.path}>{baseName(file.path)}</b><span className="muted small">{parentOf(file.path) ? `/${parentOf(file.path)}` : "Raiz"}</span></div>
        <button className="icon-btn" onClick={onClose}><Icon name="x" size={18} /></button>
      </header>
      <div className="preview">{preview}</div>
      <div className="d-actions">
        <a className="btn primary" href={urlOf(file.path)} target="_blank" rel="noreferrer">Abrir</a>
        <a className="btn" href={`${urlOf(file.path)}?download=1`}><Icon name="download" size={16} />Baixar</a>
        <button className="btn" onClick={onMove}><Icon name="move" size={16} />Mover</button>
        <button className="btn" onClick={onRename}><Icon name="edit" size={16} /></button>
        <button className="btn danger" onClick={onDelete}><Icon name="trash" size={16} /></button>
      </div>
      <dl className="info">
        <dt>Tipo</dt><dd>{kindLabel(file.kind)} <span className="muted">· {file.mime.split(";")[0]}</span></dd>
        <dt>Tamanho</dt><dd>{fmtBytes(file.size)}</dd>
        <dt>Chunks</dt><dd>{file.chunks} × {fmtBytes(file.chunkSize)} <span className="lock"><Icon name="lock" size={12} /> AES-256-GCM</span></dd>
        <dt>Enviado</dt><dd>{fmtDate(file.createdAt)}</dd>
        <dt>Atualizado</dt><dd>{fmtDate(file.updatedAt)}</dd>
        {meta?.image && <><dt>Dimensões</dt><dd>{meta.image.width} × {meta.image.height}px</dd></>}
        {meta?.document && <><dt>Documento</dt><dd>{[meta.document.format, meta.document.sheets && `${meta.document.sheets} planilhas`, meta.document.slides && `${meta.document.slides} slides`, meta.document.pages && `${meta.document.pages} págs.`].filter(Boolean).join(" · ")}</dd></>}
      </dl>
      <h4>Links <span className="muted small">— legíveis por agents e outros sites</span></h4>
      <ul className="links">
        {links.map(([label, u]) => (
          <li key={label}><span className="l-name">{label}</span><code title={u}>{u.length > 44 ? "…" + u.slice(-42) : u}</code><button className="icon-btn" onClick={() => copy(u)} title="Copiar"><Icon name="copy" size={15} /></button></li>
        ))}
      </ul>
    </aside>
  );
}

/* ================================================================ modais */

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label={title}><header><h3>{title}</h3><button className="icon-btn" onClick={onClose}><Icon name="x" size={18} /></button></header>{children}</div>
    </div>
  );
}

function TextModal({ title, label, initial, confirm, onClose, onConfirm }: { title: string; label: string; initial: string; confirm: string; onClose: () => void; onConfirm: (v: string) => void }) {
  const [v, setV] = useState(initial.includes("/") && title === "Renomear" ? baseName(initial) : initial);
  return (
    <Modal title={title} onClose={onClose}>
      <label className="field"><span>{label}</span><input autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && v.trim() && onConfirm(v.trim())} /></label>
      <div className="actions"><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={!v.trim()} onClick={() => onConfirm(v.trim())}>{confirm}</button></div>
    </Modal>
  );
}

function MoveModal({ sources, folders, cwd, onClose, onConfirm }: { sources: string[]; folders: string[]; cwd: string; onClose: () => void; onConfirm: (dest: string) => void }) {
  const [dest, setDest] = useState(cwd);
  const blocked = (f: string) => sources.some((s) => f === s || f.startsWith(s + "/"));
  const list = folders.filter((f) => !blocked(f) && (!dest || f.toLowerCase().includes(dest.toLowerCase())));
  const invalid = blocked(dest) && dest !== "";
  return (
    <Modal title={`Mover ${sources.length} item(ns)`} onClose={onClose}>
      <label className="field"><span>Pasta de destino <em className="muted">(digite um caminho novo para criar)</em></span>
        <input autoFocus value={dest} placeholder="Raiz" onChange={(e) => setDest(e.target.value.replace(/^\/+/, ""))} onKeyDown={(e) => e.key === "Enter" && !invalid && onConfirm(dest.trim())} /></label>
      <ul className="picker">
        <li><button onClick={() => setDest("")} className={dest === "" ? "on" : ""}><Icon name="database" size={16} />Raiz</button></li>
        {list.slice(0, 80).map((f) => (
          <li key={f} style={{ paddingLeft: (f.split("/").length - 1) * 16 }}><button onClick={() => setDest(f)} className={dest === f ? "on" : ""}><Icon name="folder" size={16} />{baseName(f)}<span className="muted small">{parentOf(f)}</span></button></li>
        ))}
      </ul>
      {invalid && <p className="err small">Não dá pra mover uma pasta para dentro dela mesma.</p>}
      <div className="actions"><button className="btn" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={invalid} onClick={() => onConfirm(dest.trim())}>Mover para /{dest}</button></div>
    </Modal>
  );
}

function DeleteModal({ paths, files, onClose, onConfirm }: { paths: string[]; files: FileItem[]; onClose: () => void; onConfirm: () => void }) {
  const hit = files.filter((f) => paths.some((p) => f.path === p || f.path.startsWith(p + "/")));
  const size = hit.reduce((s, f) => s + f.size, 0);
  const folders = paths.filter((p) => !files.some((f) => f.path === p)).length;
  return (
    <Modal title="Excluir definitivamente?" onClose={onClose}>
      <p>Vai remover <b>{fmtNum(hit.length)} arquivo(s)</b> ({fmtBytes(size)}){folders ? <> e <b>{folders} pasta(s)</b></> : null} do CDN. Os links deixam de funcionar.</p>
      <ul className="names">{paths.slice(0, 8).map((p) => <li key={p}><Icon name={files.some((f) => f.path === p) ? "file" : "folder"} size={14} />{p}</li>)}{paths.length > 8 && <li className="muted">… e mais {paths.length - 8}</li>}</ul>
      <p className="muted small">O histórico do Git mantém os blocos antigos, mas eles são ilegíveis sem a chave do cofre.</p>
      <div className="actions"><button className="btn" onClick={onClose}>Cancelar</button><button className="btn danger solid" onClick={onConfirm}><Icon name="trash" size={16} />Excluir</button></div>
    </Modal>
  );
}
