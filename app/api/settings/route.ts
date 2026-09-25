import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

async function current() {
  return prisma.settings.upsert({
    where: { id: "default" },
    update: {},
    create: { id: "default" },
  });
}

export async function GET() {
  const settings = await current();
  return NextResponse.json({
    ingestIntervalMin: settings.ingestIntervalMin,
    lastIngestAt: settings.lastIngestAt,
  });
}

export async function PUT(request: Request) {
  const body = await request.json();
  const ingestIntervalMin = Math.max(15, Math.min(24 * 60, Number(body.ingestIntervalMin) || 60));
  const settings = await prisma.settings.upsert({
    where: { id: "default" },
    update: { ingestIntervalMin },
    create: { id: "default", ingestIntervalMin },
  });
  return NextResponse.json({
    ingestIntervalMin: settings.ingestIntervalMin,
    lastIngestAt: settings.lastIngestAt,
  });
}
