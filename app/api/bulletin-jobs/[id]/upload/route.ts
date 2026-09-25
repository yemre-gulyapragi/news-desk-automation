import { NextResponse } from "next/server";
import { acceptAnchorUpload, workspaceByJobToken } from "@/lib/bulletin/jobs";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Kaggle'dan gelen spiker videosu. Authorization: Bearer <kaggleJobToken>.
 * Gövde: multipart/form-data alanı "video" (mp4) veya doğrudan video/mp4 ham gövde.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const workspace = await workspaceByJobToken(request.headers.get("authorization"));
  if (!workspace) return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  const { id } = await params;
  const type = request.headers.get("content-type") || "";
  let buffer: Buffer | null = null;
  if (type.includes("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    const file = form?.get("video");
    if (file instanceof File && file.size) buffer = Buffer.from(await file.arrayBuffer());
  } else {
    buffer = Buffer.from(await request.arrayBuffer());
  }
  if (!buffer?.length) return NextResponse.json({ error: "Video gövdesi boş" }, { status: 400 });
  const result = await acceptAnchorUpload(workspace, id, buffer);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true, used: result.used, path: result.path });
}
