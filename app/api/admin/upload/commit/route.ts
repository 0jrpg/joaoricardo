import { fail, ok } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { commitUploads, type ConflictMode, type UploadItem } from "@/lib/vault";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Fecha um ou mais uploads: UM commit atômico com chunks + manifestos + catálogo. */
export async function POST(req: Request) {
  const denied = await requireAdmin(req, { write: true });
  if (denied) return denied;
  try {
    const body = (await req.json()) as { items: UploadItem[]; onConflict?: ConflictMode };
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 200) throw new Error("Lote de uploads inválido.");
    const mode: ConflictMode = ["replace", "rename", "skip"].includes(body.onConflict as string) ? (body.onConflict as ConflictMode) : "replace";
    const items = body.items.map((i) => ({
      id: String(i.id), path: String(i.path), size: Number(i.size), chunkSize: Number(i.chunkSize),
      chunkShas: Array.isArray(i.chunkShas) ? i.chunkShas.map(String) : [], sniff: typeof i.sniff === "string" ? i.sniff : null,
    }));
    return ok(await commitUploads(items, mode));
  } catch (e) {
    return fail(e);
  }
}
