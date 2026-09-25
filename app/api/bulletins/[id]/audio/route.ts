import { readFile } from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { absolutePublicFile } from "@/lib/video";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const bulletin = await prisma.bulletin.findUnique({ where: { id }, select: { audioPath: true } });
  if (!bulletin?.audioPath) return new NextResponse("Not found", { status: 404 });
  const file = absolutePublicFile(bulletin.audioPath);
  const buffer = await readFile(file).catch(() => null);
  if (!buffer) return new NextResponse("Not found", { status: 404 });
  const ext = path.extname(file).toLowerCase();
  const type = ext === ".mp3" ? "audio/mpeg" : ext === ".wav" ? "audio/wav" : "audio/mp4";
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": type,
      "Content-Length": String(buffer.length),
      "Cache-Control": "no-store",
    },
  });
}
