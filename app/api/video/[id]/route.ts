import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "stream";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { absolutePublicFile, isVideoAsset } from "@/lib/video";

export const dynamic = "force-dynamic";

function parseRange(header: string | null, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header || "");
  if (!match) return null;
  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end: Math.min(end, size - 1) };
}

async function resolveVideo(id: string) {
  const assetId = id.replace(/\.(mp4|mov|m4v)$/i, "");
  const asset = await prisma.draftAsset.findUnique({ where: { id: assetId } });
  if (!asset || !isVideoAsset(asset)) return null;
  if (!/^https?:\/\//i.test(asset.path)) {
    const file = absolutePublicFile(asset.path);
    const info = await stat(file).catch(() => null);
    if (info?.isFile()) return { file, size: info.size, remoteUrl: "" };
  }
  const remote = asset.remoteUrl || (/^https?:\/\//i.test(asset.path) ? asset.path : "");
  if (/^https:\/\//i.test(remote) && !/localhost|127\.0\.0\.1/i.test(remote)) {
    return { file: "", size: 0, remoteUrl: remote };
  }
  return null;
}

export async function HEAD(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const video = await resolveVideo(id);
  if (!video) return new NextResponse("Not found", { status: 404 });
  if (video.remoteUrl) return NextResponse.redirect(video.remoteUrl, 302);
  return new NextResponse(null, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(video.size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=86400",
    },
  });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const video = await resolveVideo(id);
  if (!video) return new NextResponse("Not found", { status: 404 });
  if (video.remoteUrl) return NextResponse.redirect(video.remoteUrl, 302);

  const range = parseRange(request.headers.get("range"), video.size);
  if (range) {
    const stream = createReadStream(video.file, { start: range.start, end: range.end });
    return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(range.end - range.start + 1),
        "Content-Range": `bytes ${range.start}-${range.end}/${video.size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=86400",
      },
    });
  }

  const stream = createReadStream(video.file);
  return new NextResponse(Readable.toWeb(stream) as ReadableStream, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(video.size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
