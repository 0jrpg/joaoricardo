import { getStats } from "@/lib/analytics";
import { fail, ok } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  try {
    const days = Number(new URL(req.url).searchParams.get("days") || 30);
    return ok(await getStats(Number.isFinite(days) ? days : 30));
  } catch (e) {
    return fail(e);
  }
}
