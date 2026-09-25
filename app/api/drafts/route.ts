import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { recoverStalePublishing } from "@/lib/publish";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const workspaceId = searchParams.get("workspaceId");
  if (!workspaceId) {
    return NextResponse.json({ error: "workspaceId gerekli" }, { status: 400 });
  }
  await recoverStalePublishing();
  const status = searchParams.get("status") || "pending,edited,held";
  const statuses = status.split(",").map((value) => value.trim());

  const drafts = await prisma.draft.findMany({
    where: { workspaceId, status: { in: statuses } },
    include: {
      rawItem: { include: { source: true } },
      assets: { orderBy: { createdAt: "desc" } },
    },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json(drafts);
}
