import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { ensureFramedDraftMedia } from "@/lib/social-publish";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; kind: string }> },
) {
  const { id, kind } = await params;
  const draft = await prisma.draft.findUnique({ where: { id } });
  if (!draft) return new NextResponse("Not found", { status: 404 });

  const framed = await ensureFramedDraftMedia(draft, { stillVideo: false });
  const jpeg = kind === "story" ? framed.storyJpeg : framed.feedJpeg || framed.sourceJpeg;
  if (!jpeg) return new NextResponse("Not found", { status: 404 });

  return new NextResponse(Uint8Array.from(jpeg), {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "no-store",
    },
  });
}
