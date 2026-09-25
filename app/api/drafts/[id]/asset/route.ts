import { randomUUID } from "crypto";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { toInstagramJpeg } from "@/lib/jpeg";
import { saveDraftVideo } from "@/lib/video";

export const maxDuration = 180;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const draft = await prisma.draft.findUnique({ where: { id } });
  if (!draft) {
    return NextResponse.json({ error: "Taslak bulunamadı" }, { status: 404 });
  }

  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Dosya yok" }, { status: 400 });
  }

  const isVideo = file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(file.name);
  if (isVideo) {
    try {
      const video = await saveDraftVideo(id, Buffer.from(await file.arrayBuffer()));
      const asset = await prisma.draftAsset.create({
        data: {
          draftId: id,
          path: video.path,
          kind: video.kind,
          reason: "Videoyu sen yükledin.",
          remoteUrl: video.remoteUrl,
        },
      });
      return NextResponse.json(asset);
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Video Reels formatına çevrilemedi" },
        { status: 400 },
      );
    }
  }

  const filename = `${id}-${randomUUID()}.jpg`;
  const dir = path.join(process.cwd(), "public", "uploads");
  await mkdir(dir, { recursive: true });
  const jpeg = await toInstagramJpeg(Buffer.from(await file.arrayBuffer()));
  await writeFile(path.join(dir, filename), jpeg);

  const asset = await prisma.draftAsset.create({
    data: {
      draftId: id,
      path: `/uploads/${filename}`,
      kind: "upload",
      reason: "Görseli sen yükledin.",
    },
  });

  return NextResponse.json(asset);
}
