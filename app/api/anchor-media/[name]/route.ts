import { readFile } from "fs/promises";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { anchorImagePath } from "@/lib/bulletin/anchor";
import type { AnchorRole } from "@/lib/bulletin/script";
import { parseAnchorAudio } from "@/lib/bulletin/tts";
import { absolutePublicFile } from "@/lib/video";

export const dynamic = "force-dynamic";

/**
 * Spiker servislerinin (Kaggle, D-ID) indirdiği medya. D-ID adresin uzantıyla bitmesini ister.
 * {workspaceId}-{female|male}.jpg → referans görsel
 * {bulletinId}-{female|male}.m4a  → spikerin kamera sesi
 */
export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const match = /^([a-z0-9]{10,40})-(female|male)\.(jpg|m4a)$/i.exec(name);
  if (!match) return new NextResponse("Not found", { status: 404 });
  const [, id, roleText, ext] = match;
  const role = roleText.toLowerCase() as AnchorRole;
  let file = "";
  if (ext.toLowerCase() === "jpg") {
    file = anchorImagePath(id, role);
  } else {
    const bulletin = await prisma.bulletin.findUnique({ where: { id }, select: { anchorAudio: true } });
    const track = bulletin ? parseAnchorAudio(bulletin.anchorAudio)[role] : undefined;
    if (!track?.path) return new NextResponse("Not found", { status: 404 });
    file = absolutePublicFile(track.path);
  }
  const buffer = await readFile(file).catch(() => null);
  if (!buffer) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": ext.toLowerCase() === "jpg" ? "image/jpeg" : "audio/mp4",
      "Content-Length": String(buffer.length),
      "Cache-Control": "no-store",
    },
  });
}
