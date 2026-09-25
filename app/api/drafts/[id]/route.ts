import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { publishDraftById } from "@/lib/publish";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params;
  const body = await request.json();
  const action = String(body.action || "edit");

  const current = await prisma.draft.findUnique({ where: { id } });
  if (!current) {
    return NextResponse.json({ error: "Taslak bulunamadı" }, { status: 404 });
  }

  if (action === "approve" || action === "retry") {
    const data: Record<string, string> = {};
    if (typeof body.title === "string") data.title = body.title;
    if (typeof body.summary === "string") data.summary = body.summary;
    if (typeof body.body === "string") data.body = body.body;
    if (typeof body.captionX === "string") data.captionX = body.captionX;
    if (typeof body.captionInstagram === "string") data.captionInstagram = body.captionInstagram;
    if (typeof body.captionFacebook === "string") data.captionFacebook = body.captionFacebook;
    if (typeof body.channels === "string") data.channels = body.channels;
    if (Array.isArray(body.channels)) data.channels = body.channels.join(",");
    if (Object.keys(data).length) {
      await prisma.draft.update({ where: { id }, data });
    }
    try {
      return NextResponse.json(await publishDraftById(id, { social: action === "retry" ? "now" : "queue" }));
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Yayın başarısız" },
        { status: 500 },
      );
    }
  }

  const data: Record<string, string> = {};
  if (typeof body.title === "string") data.title = body.title;
  if (typeof body.summary === "string") data.summary = body.summary;
  if (typeof body.body === "string") data.body = body.body;
  if (typeof body.captionX === "string") data.captionX = body.captionX;
  if (typeof body.captionInstagram === "string") data.captionInstagram = body.captionInstagram;
  if (typeof body.captionFacebook === "string") data.captionFacebook = body.captionFacebook;
  if (typeof body.channels === "string") data.channels = body.channels;
  if (Array.isArray(body.channels)) data.channels = body.channels.join(",");

  if (action === "reject") {
    data.status = "rejected";
    data.rejectReason = String(body.rejectReason || "Reddedildi");
  } else if (action === "hold") {
    data.status = "held";
  } else if (action === "restore") {
    data.status = "edited";
    data.rejectReason = "";
  } else if (action === "edit") {
    data.status = current.status === "ready" ? "ready" : "edited";
  }

  const draft = await prisma.draft.update({
    where: { id },
    data,
    include: {
      rawItem: { include: { source: true } },
      assets: { orderBy: { createdAt: "desc" } },
    },
  });

  return NextResponse.json(draft);
}
