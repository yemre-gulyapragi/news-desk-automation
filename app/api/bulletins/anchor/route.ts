import { after, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  anchorStatus,
  prepareAnchorBase,
  rebuildAnchorFaces,
  removeAnchorBase,
  removePrimaryImage,
  saveAnchorUpload,
  savePrimaryImage,
} from "@/lib/bulletin/anchor";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

async function workspaceOr404(workspaceId: string) {
  if (!workspaceId) return null;
  return prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, kaggleJobToken: true } });
}

export async function GET(request: Request) {
  const workspaceId = new URL(request.url).searchParams.get("workspaceId") || "";
  const workspace = await workspaceOr404(workspaceId);
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  return NextResponse.json(await anchorStatus(workspace.id, workspace.kaggleJobToken));
}

/**
 * Yedek spiker baz videosu yükle (multipart: workspaceId, video), ana spiker referans görseli yükle
 * (multipart: workspaceId, role=primary, image) veya yalnızca yüz önbelleğini yeniden üret (JSON: action=faces).
 */
export async function POST(request: Request) {
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    const body = (await request.json().catch(() => ({}))) as { workspaceId?: string; action?: string };
    const workspace = await workspaceOr404(String(body.workspaceId || ""));
    if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
    if (body.action !== "faces") return NextResponse.json({ error: "Geçersiz işlem" }, { status: 400 });
    const status = await anchorStatus(workspace.id);
    if (status.preparing) return NextResponse.json({ error: "Hazırlık zaten sürüyor" }, { status: 409 });
    after(async () => {
      await rebuildAnchorFaces(workspace.id);
    });
    return NextResponse.json({ ok: true, started: true });
  }

  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Form okunamadı" }, { status: 400 });
  const workspace = await workspaceOr404(String(form.get("workspaceId") || ""));
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });

  if (String(form.get("role") || "") === "primary") {
    const image = form.get("image");
    if (!(image instanceof File) || !image.size) {
      return NextResponse.json({ error: "Görsel dosyası seçilmedi" }, { status: 400 });
    }
    if (image.size > MAX_IMAGE_BYTES) return NextResponse.json({ error: "Görsel 20 MB'tan büyük" }, { status: 400 });
    try {
      const url = await savePrimaryImage(workspace.id, Buffer.from(await image.arrayBuffer()));
      return NextResponse.json({ ok: true, url });
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Görsel kaydedilemedi" }, { status: 400 });
    }
  }

  const file = form.get("video");
  if (!(file instanceof File) || !file.size) {
    return NextResponse.json({ error: "Video dosyası seçilmedi" }, { status: 400 });
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "Video 200 MB'tan büyük" }, { status: 400 });
  }
  const status = await anchorStatus(workspace.id);
  if (status.preparing) return NextResponse.json({ error: "Önceki hazırlık sürüyor, bitmesini bekle" }, { status: 409 });
  const raw = await saveAnchorUpload(workspace.id, Buffer.from(await file.arrayBuffer()));
  after(async () => {
    await prepareAnchorBase(workspace.id, raw);
  });
  return NextResponse.json({ ok: true, started: true });
}

export async function DELETE(request: Request) {
  const url = new URL(request.url);
  const workspaceId = url.searchParams.get("workspaceId") || "";
  const workspace = await workspaceOr404(workspaceId);
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  if (url.searchParams.get("role") === "primary") await removePrimaryImage(workspace.id);
  else await removeAnchorBase(workspace.id);
  return NextResponse.json({ ok: true });
}
