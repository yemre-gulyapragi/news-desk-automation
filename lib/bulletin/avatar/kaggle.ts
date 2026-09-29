import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Bulletin, Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { anchorImageUrl } from "@/lib/bulletin/anchor";
import { parseAnchorVideos, pendingRoles, saveAnchorVideo, updateAnchorVideo } from "@/lib/bulletin/avatar";
import { ANCHOR_ROLES, type AnchorRole } from "@/lib/bulletin/script";
import { istanbulDateTime } from "@/lib/bulletin/time";
import { parseAnchorAudio } from "@/lib/bulletin/tts";
import { publicOrigin } from "@/lib/social-publish";

export type BulletinJobTask = {
  role: AnchorRole;
  /** Spikerin yalnızca kamerada okuduğu parçalar (m4a, 48 kHz) */
  audioUrl: string;
  audioDuration: number;
  referenceImageUrl: string;
};

export type BulletinJob = {
  id: string;
  date: string;
  status: string;
  createdAt: Date;
  claimedAt: Date | null;
  /** Bu saate kadar videolar gelmezse panel yedeğe geçer (UTC ISO). */
  deadlineAt: Date;
  tasks: BulletinJobTask[];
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

export function anchorAudioUrl(bulletinId: string, role: AnchorRole) {
  return `${publicOrigin()}/api/anchor-media/${bulletinId}-${role}.m4a`;
}

async function toJob(bulletin: Bulletin, workspace: Workspace): Promise<BulletinJob> {
  const { fallbackMinute } = await import("@/lib/bulletin/pipeline");
  const audio = parseAnchorAudio(bulletin.anchorAudio);
  const pending = pendingRoles(parseAnchorVideos(bulletin.anchorVideos));
  return {
    id: bulletin.id,
    date: bulletin.date,
    status: bulletin.status,
    createdAt: bulletin.createdAt,
    claimedAt: bulletin.avatarClaimedAt,
    deadlineAt: istanbulDateTime(bulletin.date, fallbackMinute(workspace, bulletin.date)),
    tasks: pending
      .filter((role) => audio[role])
      .map((role) => ({
        role,
        audioUrl: anchorAudioUrl(bulletin.id, role),
        audioDuration: audio[role]?.duration || 0,
        referenceImageUrl: anchorImageUrl(workspace.id, role, true),
      })),
  };
}

/** Kaggle'ın alacağı işler: spikerlerini bekleyen bültenler (en az bir rol bekliyor). */
export async function pendingJobs(workspace: Workspace): Promise<BulletinJob[]> {
  const rows = await prisma.bulletin.findMany({
    where: { workspaceId: workspace.id, status: "avatar_pending", avatarProvider: "kaggle" },
    orderBy: { date: "desc" },
    take: 5,
  });
  const jobs = await Promise.all(rows.map((row) => toJob(row, workspace)));
  return jobs.filter((job) => job.tasks.length);
}

async function jobOf(workspace: Workspace, id: string) {
  const bulletin = await prisma.bulletin.findUnique({ where: { id } });
  if (!bulletin || bulletin.workspaceId !== workspace.id) return null;
  return bulletin;
}

async function log(id: string, level: "info" | "warn" | "error", message: string) {
  const { parseLog } = await import("@/lib/bulletin/pipeline");
  const current = await prisma.bulletin.findUnique({ where: { id }, select: { log: true } });
  const entries = parseLog(current?.log || "[]");
  entries.push({ at: new Date().toISOString(), step: "kaggle", level, message: message.slice(0, 600) });
  await prisma.bulletin.update({ where: { id }, data: { log: JSON.stringify(entries.slice(-60)) } });
}

export function parseRole(value: unknown): AnchorRole | null {
  const text = String(value || "").trim().toLowerCase();
  return (ANCHOR_ROLES as string[]).includes(text) ? (text as AnchorRole) : null;
}

/** Tüm roller bittiyse (hazır/başarısız/atlandı) montaja devam eder. */
async function continueIfSettled(bulletinId: string) {
  const bulletin = await prisma.bulletin.findUnique({ where: { id: bulletinId } });
  if (!bulletin || bulletin.status !== "avatar_pending") return;
  if (pendingRoles(parseAnchorVideos(bulletin.anchorVideos)).length) return;
  const { resumeProduction } = await import("@/lib/bulletin/pipeline");
  await resumeProduction(bulletinId).catch(() => undefined);
}

export async function claimJob(workspace: Workspace, id: string, note = "") {
  const bulletin = await jobOf(workspace, id);
  if (!bulletin) return { ok: false as const, error: "İş bulunamadı" };
  if (bulletin.avatarProvider !== "kaggle") return { ok: false as const, error: "Bu bülten Kaggle spikeri beklemiyor" };
  const now = new Date();
  await prisma.bulletin.update({ where: { id }, data: { avatarClaimedAt: now, avatarJobError: "" } });
  for (const role of pendingRoles(parseAnchorVideos(bulletin.anchorVideos))) {
    await updateAnchorVideo(id, role, { claimedAt: now.toISOString() });
  }
  await log(id, "info", `Kaggle işi aldı${note ? `: ${note}` : ""}.`);
  return { ok: true as const };
}

/**
 * role verilirse o spikerin denemesi başarısız sayılır. Yedeğe geçiş saatine vakit varsa rol beklemede kalır
 * (not defteri yeniden çalışınca aynı işi alır); vakit yoksa başarısız işaretlenir ve montaj spikersiz sürer.
 * role verilmezse genel hata olarak loglanır.
 */
export async function reportJobError(workspace: Workspace, id: string, message: string, role: AnchorRole | null) {
  const bulletin = await jobOf(workspace, id);
  if (!bulletin) return { ok: false as const, error: "İş bulunamadı" };
  const text = message.trim().slice(0, 600) || "Kaggle hata bildirdi";
  await prisma.bulletin.update({ where: { id }, data: { avatarJobError: text } });
  await log(id, "error", `Kaggle hata${role ? ` (${role})` : ""}: ${text}`);
  if (!role) return { ok: true as const };
  const { fallbackDue, fallbackMinute } = await import("@/lib/bulletin/pipeline");
  if (!fallbackDue(workspace, bulletin.date)) {
    const minute = fallbackMinute(workspace, bulletin.date);
    const clock = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    await updateAnchorVideo(id, role, { status: "pending", error: text, claimedAt: undefined });
    await log(id, "warn", `${role === "female" ? "Kadın" : "Erkek"} spiker beklemede kalıyor; Kaggle ${clock}'a kadar yeniden deneyebilir.`);
    // Not defteri hatadan sonra kapanır; bir kez daha panelden başlatılır (GPU kotası için en fazla bir tekrar).
    const { parseLog } = await import("@/lib/bulletin/pipeline");
    const current = await prisma.bulletin.findUnique({ where: { id }, select: { log: true } });
    const restarted = parseLog(current?.log || "[]").some((entry) => /yeniden başlatıldı/.test(entry.message));
    if (!restarted) {
      const { triggerKaggleRun } = await import("@/lib/bulletin/avatar/kaggle-trigger");
      const started = await triggerKaggleRun(workspace);
      await log(id, started.ok ? "info" : "warn", started.ok ? "Kaggle not defteri yeniden başlatıldı." : started.message);
    }
    return { ok: true as const, retry: true };
  }
  await updateAnchorVideo(id, role, { status: "failed", error: text });
  await continueIfSettled(id);
  return { ok: true as const, retry: false };
}

/**
 * Kaggle'dan gelen spiker videosunu kabul eder. Diğer spiker de bittiyse montaj hemen başlar;
 * yedeğe geçilmişse dosya saklanır ama kullanılmaz.
 */
export async function acceptAnchorUpload(workspace: Workspace, id: string, role: AnchorRole, buffer: Buffer) {
  const bulletin = await jobOf(workspace, id);
  if (!bulletin) return { ok: false as const, status: 404, error: "İş bulunamadı" };
  const saved = await saveAnchorVideo(id, role, buffer);
  if (!saved.ok) {
    await log(id, "error", `Kaggle videosu (${role}) reddedildi: ${saved.error}`);
    return { ok: false as const, status: 400, error: saved.error };
  }
  const expected = parseAnchorAudio(bulletin.anchorAudio)[role]?.duration || 0;
  if (expected && Math.abs(saved.duration - expected) > 3) {
    await log(id, "warn", `Kaggle videosu (${role}) ${saved.duration.toFixed(1)} sn, ses ${expected.toFixed(1)} sn; montajda eşlenecek.`);
  }
  const state = parseAnchorVideos(bulletin.anchorVideos)[role];
  const waiting = bulletin.status === "avatar_pending" && bulletin.avatarProvider === "kaggle" && state?.status === "pending";
  if (!waiting) {
    await log(id, "warn", `Kaggle videosu (${role}) geç geldi (durum: ${bulletin.status}); kullanılmadı.`);
    return { ok: true as const, status: 200, used: false, path: saved.path };
  }
  await updateAnchorVideo(id, role, { status: "ready", path: saved.path, error: "" });
  await log(id, "info", `${role === "female" ? "Kadın" : "Erkek"} spiker videosu geldi: ${saved.duration.toFixed(1)} sn.`);
  await continueIfSettled(id);
  return { ok: true as const, status: 200, used: true, path: saved.path };
}
