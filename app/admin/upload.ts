import { api, AuthError, post, type Limits } from "./api";

export type JobStatus = "queued" | "uploading" | "committing" | "done" | "error" | "skipped";
export type UploadJob = {
  key: string; file: File; path: string; status: JobStatus; sent: number; chunks: number; chunkSize: number;
  error?: string; finalPath?: string;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

async function sendChunk(id: string, index: number, blob: Blob): Promise<{ sha: string; sniff: string | null }> {
  let last: unknown;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await api(`/api/admin/upload/chunk?id=${id}&i=${index}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: blob });
    } catch (e) {
      last = e;
      if (e instanceof AuthError) throw e;
      await sleep(Math.min(1000 * 2 ** attempt, 15000));
    }
  }
  throw last;
}

type Done = { id: string; path: string; size: number; chunkSize: number; chunkShas: string[]; sniff: string | null; job: UploadJob };

/**
 * Envia os arquivos: cada um é fatiado em chunks (3 em paralelo, com retry),
 * e os commits são agrupados em lotes — menos commits, menos rate limit.
 */
export async function runUploads(
  jobs: UploadJob[], limits: Limits, onConflict: "replace" | "rename", notify: () => void, signal: { cancelled: boolean }
): Promise<void> {
  let batch: Done[] = [];
  let batchChunks = 0;

  const flush = async () => {
    if (!batch.length) return;
    const items = batch;
    batch = []; batchChunks = 0;
    items.forEach((d) => { d.job.status = "committing"; });
    notify();
    try {
      const res = await post<{ saved: { path: string; requested: string }[]; skipped: string[] }>("/api/admin/upload/commit", {
        items: items.map(({ job, ...rest }) => rest), onConflict,
      });
      for (const d of items) {
        const s = res.saved.find((x) => x.requested === d.path);
        d.job.status = s ? "done" : "skipped";
        d.job.finalPath = s?.path;
      }
    } catch (e) {
      for (const d of items) { d.job.status = "error"; d.job.error = e instanceof Error ? e.message : String(e); }
    }
    notify();
  };

  for (const job of jobs) {
    if (signal.cancelled) break;
    if (job.file.size > limits.maxFileSize) {
      job.status = "error"; job.error = `Acima do limite de ${Math.round(limits.maxFileSize / 1048576)} MB.`; notify(); continue;
    }
    job.status = "uploading"; job.sent = 0; job.error = undefined;
    const chunkSize = job.file.size > limits.largeFileThreshold ? limits.largeChunkSize : limits.chunkSize;
    const count = job.file.size === 0 ? 0 : Math.ceil(job.file.size / chunkSize);
    job.chunkSize = chunkSize; job.chunks = count;
    notify();
    const id = hex();
    const shas: string[] = new Array(count);
    let sniff: string | null = null, next = 0, failed: unknown = null;
    await Promise.all(Array.from({ length: Math.min(3, count) }, async () => {
      while (next < count && !failed && !signal.cancelled) {
        const i = next++;
        try {
          const blob = job.file.slice(i * chunkSize, Math.min((i + 1) * chunkSize, job.file.size));
          const r = await sendChunk(id, i, blob);
          shas[i] = r.sha;
          if (i === 0) sniff = r.sniff;
          job.sent += blob.size; notify();
        } catch (e) { failed = e; }
      }
    }));
    if (failed || signal.cancelled) {
      job.status = "error"; job.error = signal.cancelled ? "Cancelado." : failed instanceof Error ? failed.message : "Falha no envio."; notify();
      continue;
    }
    batch.push({ id, path: job.path, size: job.file.size, chunkSize, chunkShas: shas, sniff, job });
    batchChunks += count;
    if (batch.length >= 25 || batchChunks >= 60) await flush();
  }
  await flush();
}

/* ---- pastas arrastadas (webkitGetAsEntry) ---- */
type FsEntry = { isFile: boolean; isDirectory: boolean; name: string; file?: (cb: (f: File) => void, err: (e: unknown) => void) => void; createReader?: () => { readEntries: (cb: (e: FsEntry[]) => void, err: (e: unknown) => void) => void } };

async function walk(entry: FsEntry, prefix: string, out: { file: File; path: string }[]) {
  if (entry.isFile) {
    const f = await new Promise<File>((res, rej) => entry.file!(res, rej));
    out.push({ file: f, path: prefix + entry.name });
  } else if (entry.isDirectory) {
    const reader = entry.createReader!();
    for (;;) {
      const batch = await new Promise<FsEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await walk(e, prefix + entry.name + "/", out);
    }
  }
}

export async function collectDropped(dt: DataTransfer): Promise<{ file: File; path: string }[]> {
  const out: { file: File; path: string }[] = [];
  const entries: FsEntry[] = [];
  for (const item of Array.from(dt.items || [])) {
    const e = (item as any).webkitGetAsEntry?.();
    if (e) entries.push(e);
  }
  if (entries.length) { for (const e of entries) await walk(e, "", out); return out; }
  return Array.from(dt.files).map((file) => ({ file, path: file.name }));
}

export { hex as newId };
