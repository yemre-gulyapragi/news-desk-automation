import { NextResponse } from "next/server";
import { acceptAnchorUpload, parseRole, workspaceByJobToken } from "@/lib/bulletin/avatar/kaggle";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Kaggle'dan gelen spiker videosu. Authorization: Bearer <kaggleJobToken>.
 * Rol: ?role=female|male (veya form alanı "role"). Gövde: multipart alanı "video" (mp4) veya ham video/mp4.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const workspace = await workspaceByJobToken(request.headers.get("authorization"));
  if (!workspace) return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  const { id } = await params;
  const type = request.headers.get("content-type") || "";
  let role = parseRole(new URL(request.url).searchParams.get("role"));
  let buffer: Buffer | null = null;
  if (type.includes("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    role = role || parseRole(form?.get("role"));
    const file = form?.get("video");
    if (file instanceof File && file.size) buffer = Buffer.from(await file.arrayBuffer());
  } else {
    buffer = Buffer.from(await request.arrayBuffer());
  }
  if (!role) return NextResponse.json({ error: "role gerekli (female veya male)" }, { status: 400 });
  if (!buffer?.length) return NextResponse.json({ error: "Video gövdesi boş" }, { status: 400 });
  const result = await acceptAnchorUpload(workspace, id, role, buffer);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true, used: result.used, path: result.path });
}
