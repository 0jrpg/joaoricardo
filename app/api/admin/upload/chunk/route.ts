import { fail, ok } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { limits } from "@/lib/config";
import { putChunk } from "@/lib/vault";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Recebe UM pedaço do arquivo (em texto claro, via HTTPS), cifra e grava como blob no GitHub. */
export async function POST(req: Request) {
  const denied = await requireAdmin(req, { write: true });
  if (denied) return denied;
  try {
    const url = new URL(req.url);
    const id = url.searchParams.get("id") || "";
    const index = Number(url.searchParams.get("i"));
    const declared = Number(req.headers.get("content-length") || 0);
    if (declared > limits().largeChunkSize + 1024) return ok({ error: "Chunk grande demais." }, 413);
    const data = Buffer.from(await req.arrayBuffer());
    return ok(await putChunk(id, index, data));
  } catch (e) {
    return fail(e);
  }
}
