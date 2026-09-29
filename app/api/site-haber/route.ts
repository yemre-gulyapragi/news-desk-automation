import { after, NextResponse } from "next/server";
import { publishDraftById } from "@/lib/publish";
import { createSiteDraft, parseSiteHaber, workspaceBySiteToken } from "@/lib/site-haber";
import { postDraftToChannel, sendSiteShareReport } from "@/lib/telegram";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Sitenin panelinden elle girilen haber (Instagram / Facebook seçili). Yetki: Authorization: Bearer <siteToken>.
 * Aynı haber adresi ikinci kez gelirse yeniden paylaşılmaz.
 */
export async function POST(request: Request) {
  const workspace = await workspaceBySiteToken(request.headers.get("authorization"));
  if (!workspace) return NextResponse.json({ ok: false, hata: "Yetkisiz" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const input = parseSiteHaber(body);
  if (!input) return NextResponse.json({ ok: false, hata: "Başlık, metin veya haber adresi eksik" }, { status: 400 });

  const { draft, created } = await createSiteDraft(workspace, input);
  if (created) {
    after(async () => {
      try {
        if (input.kanallar.length) await publishDraftById(draft.id, { social: "now" });
      } catch (error) {
        console.error("site-haber paylaşım:", error);
      }
      await sendSiteShareReport(draft.id, input.url).catch((error) => console.error("site-haber telegram:", error));
      await postDraftToChannel(draft.id).catch((error) => console.error("site-haber kanal:", error));
    });
  }
  return NextResponse.json({ ok: true, draftId: draft.id, tekrar: !created });
}
