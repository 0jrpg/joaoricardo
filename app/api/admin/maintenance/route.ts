import { fail, ok } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { migrateLegacy, reindex, vaultStatus } from "@/lib/vault";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  try { return ok(await vaultStatus()); } catch (e) { return fail(e); }
}

export async function POST(req: Request) {
  const denied = await requireAdmin(req, { write: true });
  if (denied) return denied;
  try {
    const { action } = (await req.json()) as { action: string };
    if (action === "migrate") return ok(await migrateLegacy(40000));
    if (action === "reindex") return ok(await reindex());
    throw new Error("Ação desconhecida.");
  } catch (e) { return fail(e); }
}
