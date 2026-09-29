import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { createManualBulletinDraft, listPinned, nextBulletinDate, toggleBulletinPin } from "@/lib/bulletin/pin";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_UPLOAD = 60 * 1024 * 1024;

async function workspaceOf(id: string) {
  return id ? prisma.workspace.findUnique({ where: { id } }) : null;
}

/** Sıradaki bültenin tarihi ve ona elle eklenen haberler. */
export async function GET(request: Request) {
  const workspace = await workspaceOf(new URL(request.url).searchParams.get("workspaceId") || "");
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  const date = await nextBulletinDate(workspace);
  return NextResponse.json({ date, items: await listPinned(workspace.id, date) });
}

/** Yeni haber (multipart: workspaceId, title, body, photo?, video?) veya var olan haberi ekle/çıkar (JSON: workspaceId, draftId). */
export async function POST(request: Request) {
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    const body = (await request.json().catch(() => ({}))) as { workspaceId?: string; draftId?: string };
    const workspace = await workspaceOf(String(body.workspaceId || ""));
    if (!workspace || !body.draftId) return NextResponse.json({ error: "workspaceId ve draftId gerekli" }, { status: 400 });
    try {
      return NextResponse.json(await toggleBulletinPin(body.draftId, workspace));
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Eklenemedi" }, { status: 400 });
    }
  }
  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Form okunamadı" }, { status: 400 });
  const workspace = await workspaceOf(String(form.get("workspaceId") || ""));
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  const photo = form.get("photo");
  const video = form.get("video");
  const files = [photo, video].filter((item): item is File => item instanceof File && item.size > 0);
  if (files.some((file) => file.size > MAX_UPLOAD)) return NextResponse.json({ error: "Dosya 60 MB'tan büyük" }, { status: 400 });
  try {
    const { draft, date } = await createManualBulletinDraft(workspace, {
      title: String(form.get("title") || ""),
      body: String(form.get("body") || ""),
      photo: photo instanceof File ? photo : null,
      video: video instanceof File ? video : null,
    });
    return NextResponse.json({ ok: true, id: draft.id, date });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Eklenemedi" }, { status: 400 });
  }
}
