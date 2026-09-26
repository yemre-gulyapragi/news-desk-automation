import { NextResponse } from "next/server";
import { claimJob, parseRole, pendingJobs, reportJobError, workspaceByJobToken } from "@/lib/bulletin/avatar/kaggle";

export const dynamic = "force-dynamic";

/**
 * Kaggle not defteri için iş kuyruğu. Yetki: Authorization: Bearer <kaggleJobToken>.
 * GET  → bekleyen işler; her iş kadın/erkek spiker görevleri (ses URL'si, referans görsel) içerir
 * POST { action: "claim" | "error", id, role?, message? }
 */
export async function GET(request: Request) {
  const workspace = await workspaceByJobToken(request.headers.get("authorization"));
  if (!workspace) return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  const jobs = await pendingJobs(workspace);
  return NextResponse.json({ workspaceId: workspace.id, jobs });
}

export async function POST(request: Request) {
  const workspace = await workspaceByJobToken(request.headers.get("authorization"));
  if (!workspace) return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { action?: string; id?: string; role?: string; message?: string };
  const id = String(body.id || "");
  if (!id) return NextResponse.json({ error: "id gerekli" }, { status: 400 });
  if (body.action === "claim") {
    const result = await claimJob(workspace, id, String(body.message || ""));
    return NextResponse.json(result, { status: result.ok ? 200 : 404 });
  }
  if (body.action === "error") {
    const result = await reportJobError(workspace, id, String(body.message || ""), parseRole(body.role));
    return NextResponse.json(result, { status: result.ok ? 200 : 404 });
  }
  return NextResponse.json({ error: "Geçersiz işlem" }, { status: 400 });
}
