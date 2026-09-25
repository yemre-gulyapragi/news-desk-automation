import { NextResponse } from "next/server";
import { ingestSingleUrl, runIngest } from "@/lib/ingest";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const workspaceId = String(body.workspaceId || new URL(request.url).searchParams.get("workspaceId") || "");
    if (!workspaceId) {
      return NextResponse.json({ error: "workspaceId gerekli" }, { status: 400 });
    }
    const url = String(body.url || "").trim();
    const stats = url ? await ingestSingleUrl(workspaceId, url) : await runIngest(workspaceId);
    return NextResponse.json(stats);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Çekme başarısız" },
      { status: 500 },
    );
  }
}
