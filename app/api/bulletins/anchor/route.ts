import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { removeAnchorImage, saveAnchorImage } from "@/lib/bulletin/anchor";
import { anchorSetup } from "@/lib/bulletin/avatar";
import { parseRole } from "@/lib/bulletin/avatar/kaggle";

export const dynamic = "force-dynamic";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

async function workspaceOf(workspaceId: string) {
  if (!workspaceId) return null;
  return prisma.workspace.findUnique({ where: { id: workspaceId } });
}

/** Kadın/erkek spiker görselleri, motor ve hazır olma durumu. */
export async function GET(request: Request) {
  const workspace = await workspaceOf(new URL(request.url).searchParams.get("workspaceId") || "");
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  return NextResponse.json(await anchorSetup(workspace));
}

/** Spiker referans görseli yükle (multipart: workspaceId, role=female|male, image). */
export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Form okunamadı" }, { status: 400 });
  const workspace = await workspaceOf(String(form.get("workspaceId") || ""));
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  const role = parseRole(form.get("role"));
  if (!role) return NextResponse.json({ error: "role gerekli (female veya male)" }, { status: 400 });
  const image = form.get("image");
  if (!(image instanceof File) || !image.size) return NextResponse.json({ error: "Görsel dosyası seçilmedi" }, { status: 400 });
  if (image.size > MAX_IMAGE_BYTES) return NextResponse.json({ error: "Görsel 20 MB'tan büyük" }, { status: 400 });
  try {
    const saved = await saveAnchorImage(workspace.id, role, Buffer.from(await image.arrayBuffer()));
    return NextResponse.json({ ok: true, ...saved });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Görsel kaydedilemedi" }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const url = new URL(request.url);
  const workspace = await workspaceOf(url.searchParams.get("workspaceId") || "");
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  const role = parseRole(url.searchParams.get("role"));
  if (!role) return NextResponse.json({ error: "role gerekli (female veya male)" }, { status: 400 });
  await removeAnchorImage(workspace.id, role);
  return NextResponse.json({ ok: true });
}
