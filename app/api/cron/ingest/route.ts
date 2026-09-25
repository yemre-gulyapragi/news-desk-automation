import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron-auth";
import { prisma } from "@/lib/db";
import { runIngest } from "@/lib/ingest";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function ingestAll() {
  const settings = await prisma.settings.upsert({
    where: { id: "default" },
    update: {},
    create: { id: "default" },
  });
  const interval = Math.max(15, settings.ingestIntervalMin || 60);
  if (settings.lastIngestAt) {
    const elapsed = (Date.now() - settings.lastIngestAt.getTime()) / 60000;
    if (elapsed < interval) {
      return { skipped: true, waitMin: Math.ceil(interval - elapsed), workspaces: 0, created: 0 };
    }
  }

  const workspaces = await prisma.workspace.findMany({ select: { id: true, name: true } });
  const results = [];
  let created = 0;
  for (const workspace of workspaces) {
    const stats = await runIngest(workspace.id);
    created += stats.created;
    results.push({ workspaceId: workspace.id, name: workspace.name, ...stats });
  }
  await prisma.settings.update({
    where: { id: "default" },
    data: { lastIngestAt: new Date() },
  });
  return { skipped: false, waitMin: 0, workspaces: workspaces.length, created, results };
}

async function handle(request: Request) {
  if (!process.env.CRON_SECRET?.trim()) {
    return NextResponse.json({ error: "CRON_SECRET yok" }, { status: 503 });
  }
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  }
  try {
    return NextResponse.json(await ingestAll());
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Cron başarısız" },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
