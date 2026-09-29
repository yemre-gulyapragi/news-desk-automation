import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { triggerKaggleRun } from "@/lib/bulletin/avatar/kaggle-trigger";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Panelden "Kaggle'ı şimdi başlat": deneme için not defterini hemen çalıştırır. POST { workspaceId } */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { workspaceId?: string };
  const workspace = body.workspaceId ? await prisma.workspace.findUnique({ where: { id: body.workspaceId } }) : null;
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  const result = await triggerKaggleRun(workspace);
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}
