import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  approveBulletin,
  fallbackNow,
  regenerateBulletin,
  rejectBulletin,
  replaceBulletinDraft,
  updateBulletinScript,
} from "@/lib/bulletin/pipeline";
import type { BulletinScriptItem } from "@/lib/bulletin/script";
import { bulletinView } from "@/lib/bulletin/view";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { id } = await params;
  const bulletin = await prisma.bulletin.findUnique({ where: { id } });
  if (!bulletin) return NextResponse.json({ error: "Bülten bulunamadı" }, { status: 404 });
  return NextResponse.json(await bulletinView(bulletin));
}

export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params;
  const current = await prisma.bulletin.findUnique({ where: { id } });
  if (!current) return NextResponse.json({ error: "Bülten bulunamadı" }, { status: 404 });
  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    items?: Partial<BulletinScriptItem>[];
    fromDraftId?: string;
    toDraftId?: string;
    keepDrafts?: boolean;
    reason?: string;
  };
  const action = String(body.action || "");
  try {
    let updated;
    // Üretim tetikleyen işlemler arka planda sürer; panel durumu yenileyerek izler.
    const background = { background: true };
    switch (action) {
      case "regenerate":
        updated = await regenerateBulletin(id, { keepDrafts: body.keepDrafts !== false }, background);
        break;
      case "script":
        updated = await updateBulletinScript(id, Array.isArray(body.items) ? body.items : [], background);
        break;
      case "replaceDraft":
        updated = await replaceBulletinDraft(id, String(body.fromDraftId || ""), String(body.toDraftId || ""), background);
        break;
      case "fallback":
        updated = await fallbackNow(id, background);
        break;
      case "approve":
        updated = await approveBulletin(id);
        break;
      case "publish":
        updated = await approveBulletin(id, { publishNow: true });
        break;
      case "reject":
        updated = await rejectBulletin(id, String(body.reason || "Panelden reddedildi"));
        break;
      default:
        return NextResponse.json({ error: "Geçersiz işlem" }, { status: 400 });
    }
    return NextResponse.json(await bulletinView(updated));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "İşlem başarısız" },
      { status: 500 },
    );
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  const { id } = await params;
  const current = await prisma.bulletin.findUnique({ where: { id } });
  if (!current) return NextResponse.json({ error: "Bülten bulunamadı" }, { status: 404 });
  if (current.status === "published") {
    return NextResponse.json({ error: "Yayınlanmış bülten silinemez" }, { status: 400 });
  }
  await prisma.bulletin.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
