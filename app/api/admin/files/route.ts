import { fail, ok } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { baseName, joinPath } from "@/lib/paths";
import { deletePaths, makeFolder, relocate } from "@/lib/vault";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

type Body =
  | { action: "move"; sources: string[]; dest: string; onConflict?: "fail" | "rename" }
  | { action: "rename"; from: string; to: string }
  | { action: "delete"; paths: string[] }
  | { action: "mkdir"; path: string };

const list = (v: unknown, max = 5000): string[] => {
  if (!Array.isArray(v) || v.length === 0 || v.length > max) throw new Error("Seleção inválida.");
  return v.map(String);
};

export async function POST(req: Request) {
  const denied = await requireAdmin(req, { write: true });
  if (denied) return denied;
  try {
    const b = (await req.json()) as Body;
    switch (b.action) {
      case "move": {
        const dest = String(b.dest ?? "").trim();
        const pairs = list(b.sources).map((s) => [s, joinPath(dest, baseName(s))] as [string, string]);
        return ok(await relocate(pairs, b.onConflict === "rename" ? "rename" : "fail"));
      }
      case "rename": return ok(await relocate([[String(b.from), String(b.to)]]));
      case "delete": return ok(await deletePaths(list(b.paths)));
      case "mkdir": await makeFolder(String(b.path)); return ok({ ok: true });
      default: throw new Error("Ação desconhecida.");
    }
  } catch (e) {
    return fail(e);
  }
}
