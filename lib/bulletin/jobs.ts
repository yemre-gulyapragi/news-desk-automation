import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, rm, writeFile } from "fs/promises";
import path from "path";
import type { Bulletin, Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { primaryImageUrl } from "@/lib/bulletin/anchor";
import { fallbackMinute, parseLog, resumeProduction } from "@/lib/bulletin/pipeline";
import { istanbulDateTime } from "@/lib/bulletin/time";
import { publicOrigin } from "@/lib/social-publish";
import { probe } from "@/lib/video";

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

export type BulletinJob = {
  id: string;
  date: string;
  status: string;
  audioUrl: string;
  referenceImageUrl: string;
  audioDuration: number;
  voice: string;
  createdAt: Date;
  claimedAt: Date | null;
  /** Bu saate kadar video gelmezse panel yedeğe geçer (UTC ISO). */
  deadlineAt: Date;
  anchorName: string;
};

export function newJobToken() {
  return randomBytes(32).toString("hex");
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

/** Authorization: Bearer <kaggleJobToken> → iş akışı. Yoksa null. */
export async function workspaceByJobToken(header: string | null): Promise<Workspace | null> {
  const token = (header || "").startsWith("Bearer ") ? header!.slice(7).trim() : "";
  if (!token || token.length < 16) return null;
  // Token sayısı az (iş akışı başına bir); sabit zamanlı karşılaştırma için hepsi taranır.
  const candidates = await prisma.workspace.findMany({ where: { NOT: { kaggleJobToken: "" } } });
  let found: Workspace | null = null;
  const given = digest(token);
  for (const workspace of candidates) {
    if (timingSafeEqual(digest(workspace.kaggleJobToken), given)) found = workspace;
  }
  return found;
}

function audioDurationOf(bulletin: Bulletin) {
  try {
    return Number((JSON.parse(bulletin.wordTimings || "{}") as { duration?: number }).duration || 0);
  } catch {
    return 0;
  }
}

function toJob(bulletin: Bulletin, workspace: Workspace): BulletinJob {
  const origin = publicOrigin();
  return {
    id: bulletin.id,
    date: bulletin.date,
    status: bulletin.status,
    audioUrl: `${origin}/api/bulletins/${bulletin.id}/audio`,
    referenceImageUrl: `${origin}${primaryImageUrl(workspace.id)}`,
    audioDuration: audioDurationOf(bulletin),
    voice: bulletin.voice,
    createdAt: bulletin.createdAt,
    claimedAt: bulletin.avatarClaimedAt,
    deadlineAt: istanbulDateTime(bulletin.date, fallbackMinute(workspace, bulletin.date)),
    anchorName: workspace.anchorPrimaryName,
  };
}

/** Kaggle'ın alacağı işler: ana spikeri bekleyen bültenler (video henüz gelmemiş). */
export async function pendingJobs(workspace: Workspace): Promise<BulletinJob[]> {
  const rows = await prisma.bulletin.findMany({
    where: { workspaceId: workspace.id, status: "avatar_pending", avatarProvider: "kaggle", avatarVideoPath: "" },
    orderBy: { date: "desc" },
    take: 5,
  });
  return rows.map((row) => toJob(row, workspace));
}

async function jobOf(workspace: Workspace, id: string) {
  const bulletin = await prisma.bulletin.findUnique({ where: { id } });
  if (!bulletin || bulletin.workspaceId !== workspace.id) return null;
  return bulletin;
}

async function log(id: string, level: "info" | "warn" | "error", message: string) {
  const current = await prisma.bulletin.findUnique({ where: { id }, select: { log: true } });
  const entries = parseLog(current?.log || "[]");
  entries.push({ at: new Date().toISOString(), step: "kaggle", level, message: message.slice(0, 600) });
  await prisma.bulletin.update({ where: { id }, data: { log: JSON.stringify(entries.slice(-60)) } });
}

export async function claimJob(workspace: Workspace, id: string, note = "") {
  const bulletin = await jobOf(workspace, id);
  if (!bulletin) return { ok: false as const, error: "İş bulunamadı" };
  if (bulletin.avatarProvider !== "kaggle") return { ok: false as const, error: "Bu bülten ana spiker beklemiyor" };
  await prisma.bulletin.update({ where: { id }, data: { avatarClaimedAt: new Date(), avatarJobError: "" } });
  await log(id, "info", `Kaggle işi aldı${note ? `: ${note}` : ""}.`);
  return { ok: true as const };
}

export async function reportJobError(workspace: Workspace, id: string, message: string) {
  const bulletin = await jobOf(workspace, id);
  if (!bulletin) return { ok: false as const, error: "İş bulunamadı" };
  const text = message.trim().slice(0, 600) || "Kaggle hata bildirdi";
  await prisma.bulletin.update({ where: { id }, data: { avatarJobError: text } });
  await log(id, "error", `Kaggle hata: ${text}`);
  return { ok: true as const };
}

/**
 * Kaggle'dan gelen spiker videosunu kabul eder. Bülten hâlâ ana spikeri bekliyorsa üretim hemen devam eder;
 * yedeğe geçilmişse dosya saklanır ama kullanılmaz.
 */
export async function acceptAnchorUpload(workspace: Workspace, id: string, buffer: Buffer) {
  const bulletin = await jobOf(workspace, id);
  if (!bulletin) return { ok: false as const, status: 404, error: "İş bulunamadı" };
  if (!buffer.length || buffer.length > MAX_VIDEO_BYTES) {
    return { ok: false as const, status: 400, error: "Video boş veya 200 MB'tan büyük" };
  }
  await mkdir(UPLOAD_DIR, { recursive: true });
  const filename = `bulten-${bulletin.id}-spiker-kaggle.mp4`;
  const file = path.join(UPLOAD_DIR, filename);
  await writeFile(file, buffer);
  const info = await probe(file).catch(() => ({ duration: 0, hasAudio: false }));
  if (!Number.isFinite(info.duration) || info.duration < 3) {
    await rm(file, { force: true }).catch(() => undefined);
    await log(id, "error", "Kaggle videosu okunamadı veya 3 sn'den kısa.");
    return { ok: false as const, status: 400, error: "Video okunamadı veya çok kısa" };
  }
  const expected = audioDurationOf(bulletin);
  if (expected && Math.abs(info.duration - expected) > 3) {
    await log(id, "warn", `Kaggle videosu ${info.duration.toFixed(1)} sn, ses ${expected.toFixed(1)} sn; montajda kırpılacak/uzatılacak.`);
  }

  const waiting = bulletin.status === "avatar_pending" && bulletin.avatarProvider === "kaggle" && !bulletin.avatarFallbackAt;
  if (!waiting) {
    await log(id, "warn", `Kaggle videosu geç geldi (durum: ${bulletin.status}, spiker: ${bulletin.avatarProvider}); kullanılmadı.`);
    return { ok: true as const, status: 200, used: false, path: `/uploads/${filename}` };
  }
  await prisma.bulletin.update({
    where: { id },
    data: { avatarVideoPath: `/uploads/${filename}`, status: "avatar_ready", avatarJobError: "" },
  });
  await log(id, "info", `Ana spiker videosu geldi: ${info.duration.toFixed(1)} sn. Montaj başlıyor.`);
  await resumeProduction(id).catch(() => undefined);
  return { ok: true as const, status: 200, used: true, path: `/uploads/${filename}` };
}
