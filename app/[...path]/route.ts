import { serve } from "@/lib/serve";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export const GET = (req: Request) => serve(req);
export const HEAD = (req: Request) => serve(req);
export const OPTIONS = (req: Request) => serve(req);
