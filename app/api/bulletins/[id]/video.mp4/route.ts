import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "stream";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { absolutePublicFile } from "@/lib/video";

export const dynamic = "force-dynamic";

function parseRange(header: string | null, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header || "");
  if (!match) return null;
  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end: Math.min(end, size - 1) };
}

async function resolveVideo(rawId: string) {
  const id = rawId.replace(/\.(mp4|mov|m4v)$/i, "");
  const bulletin = await prisma.bulletin.findUnique({ where: { id }, select: { finalVideoPath: true } });
  if (!bulletin?.finalVideoPath) return null;
  const file = absolutePublicFile(bulletin.finalVideoPath);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return null;
  return { file, size: info.size };
}

const HEADERS = {
  "Content-Type": "video/mp4",
  "Accept-Ranges": "bytes",
  "Cache-Control": "public, max-age=3600",
};

export async function HEAD(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const video = await resolveVideo(id);
  if (!video) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(null, { headers: { ...HEADERS, "Content-Length": String(video.size) } });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const video = await resolveVideo(id);
  if (!video) return new NextResponse("Not found", { status: 404 });

  const range = parseRange(request.headers.get("range"), video.size);
  if (range) {
    const stream = createReadStream(video.file, { start: range.start, end: range.end });
    return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: {
        ...HEADERS,
        "Content-Length": String(range.end - range.start + 1),
        "Content-Range": `bytes ${range.start}-${range.end}/${video.size}`,
      },
    });
  }
  const stream = createReadStream(video.file);
  return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
    headers: { ...HEADERS, "Content-Length": String(video.size) },
  });
}
