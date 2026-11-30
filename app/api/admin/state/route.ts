import { analyticsConfigured } from "@/lib/analytics";
import { fail, ok } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { githubConfig, limits } from "@/lib/config";
import { keyFingerprint } from "@/lib/crypto";
import { loadIndex, toPublic } from "@/lib/vault";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(req: Request) {
  const denied = await requireAdmin(req);
  if (denied) return denied;
  try {
    const c = await loadIndex({ force: true });
    const g = githubConfig();
    return ok({
      files: c.index.files.map(toPublic),
      folders: c.index.folders,
      updatedAt: c.index.updatedAt,
      limits: limits(),
      analytics: analyticsConfigured(),
      system: { owner: g.owner, repo: g.repo, branch: g.branch, vaultRoot: g.vaultRoot, keyFingerprint: keyFingerprint() },
    });
  } catch (e) {
    return fail(e);
  }
}
