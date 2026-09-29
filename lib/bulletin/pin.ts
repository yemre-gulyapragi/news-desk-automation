import { mkdir, writeFile } from "fs/promises";
import path from "path";
import type { Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { formatSourceDate } from "@/lib/extract";
import { bulletinSchedule } from "@/lib/bulletin/pipeline";
import { istanbulDate, nextDate, nowMinutes } from "@/lib/bulletin/time";
import { toPlainJpeg } from "@/lib/jpeg";

/** Elle eklenen haberin kaynağı: taranmaz, yalnızca bülten için. */
export const BULLETIN_MANUAL_SOURCE = "Elle eklendi (bülten)";
const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");

/**
 * Elle eklenen haber hangi bültene girer: bugünün hazırlığı başlamadıysa bugünkü, başladıysa yarınki.
 * Sistem sormaz; panel ve Telegram aynı kuralı kullanır.
 */
export async function nextBulletinDate(workspace: Workspace, now = new Date()) {
  const today = istanbulDate(now);
  const { prepareMin } = bulletinSchedule(workspace, today);
  const started = await prisma.bulletin.findUnique({
    where: { workspaceId_date: { workspaceId: workspace.id, date: today } },
    select: { status: true },
  });
  if (nowMinutes(now) >= prepareMin || (started && started.status !== "failed")) return nextDate(today);
  return today;
}

/** Var olan haberi (taslak / yayında) sıradaki bültene ekler veya çıkarır. */
export async function toggleBulletinPin(draftId: string, workspace: Workspace) {
  const draft = await prisma.draft.findUnique({ where: { id: draftId } });
  if (!draft || draft.workspaceId !== workspace.id) throw new Error("Haber bulunamadı");
  const date = await nextBulletinDate(workspace);
  const pinned = draft.bulletinPin === date;
  await prisma.draft.update({ where: { id: draftId }, data: { bulletinPin: pinned ? "" : date } });
  return { pinned: !pinned, date };
}

/** Sistemde olmayan haberi bültene elle ekler: başlık + metin + isteğe bağlı fotoğraf / video. */
export async function createManualBulletinDraft(
  workspace: Workspace,
  input: { title: string; body: string; date?: string; photo?: File | null; video?: File | null },
) {
  const title = input.title.replace(/\s+/g, " ").trim().slice(0, 200);
  const body = input.body.trim().slice(0, 20_000);
  if (title.length < 5 || body.length < 20) throw new Error("Başlık en az 5, metin en az 20 karakter olmalı.");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(input.date || "") ? input.date! : await nextBulletinDate(workspace);

  let source = await prisma.source.findFirst({ where: { workspaceId: workspace.id, name: BULLETIN_MANUAL_SOURCE } });
  if (!source) {
    source = await prisma.source.create({
      data: { workspaceId: workspace.id, type: "news_url", platform: "web", name: BULLETIN_MANUAL_SOURCE, url: "", trust: "blocked" },
    });
  }
  const stamp = Date.now();
  const raw = await prisma.rawItem.create({
    data: {
      workspaceId: workspace.id,
      sourceId: source.id,
      title,
      content: body,
      url: "",
      publishedAt: new Date(),
      qualityScore: 100,
      dedupeKey: `bulten-elle::${stamp}::${title.slice(0, 80)}`,
      status: "drafted",
    },
  });
  const summary = body.split(/(?<=[.!?])\s+/).slice(0, 2).join(" ").slice(0, 400);
  const draft = await prisma.draft.create({
    data: {
      workspaceId: workspace.id,
      rawItemId: raw.id,
      title,
      summary,
      body,
      captionX: title,
      captionInstagram: `${title}\n\n${body}`.slice(0, 2200),
      captionFacebook: `${title}\n\n${body}`.slice(0, 5000),
      sourceName: BULLETIN_MANUAL_SOURCE,
      sourceUrl: "",
      sourceDate: formatSourceDate(new Date()),
      // Yalnızca bülten: site / sosyal medyaya ayrıca gitmez.
      status: "held",
      channels: "none",
      bulletinPin: date,
    },
  });

  await mkdir(UPLOAD_DIR, { recursive: true });
  if (input.photo && input.photo.size > 0) {
    const jpeg = await toPlainJpeg(Buffer.from(await input.photo.arrayBuffer())).catch(() => null);
    if (jpeg) {
      const name = `${draft.id}-${stamp}-kaynak.jpg`;
      await writeFile(path.join(UPLOAD_DIR, name), jpeg);
      await prisma.draftAsset.create({
        data: { draftId: draft.id, path: `/uploads/${name}`, kind: "upload", reason: "Kaynak haberi", remoteUrl: "" },
      });
    }
  }
  if (input.video && input.video.size > 0) {
    const name = `${draft.id}-${stamp}-reel.mp4`;
    await writeFile(path.join(UPLOAD_DIR, name), Buffer.from(await input.video.arrayBuffer()));
    await prisma.draftAsset.create({
      data: { draftId: draft.id, path: `/uploads/${name}`, kind: "video", reason: "Kaynak videosu", remoteUrl: "" },
    });
  }
  return { draft, date };
}

/** Bir tarihin bültenine elle eklenenler (panel listesi). */
export async function listPinned(workspaceId: string, date: string) {
  return prisma.draft.findMany({
    where: { workspaceId, bulletinPin: date },
    orderBy: { updatedAt: "asc" },
    select: { id: true, title: true, sourceName: true, status: true },
  });
}
