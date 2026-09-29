import type { Bulletin, Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { anchorImageInfo } from "@/lib/bulletin/anchor";
import {
  ENGINE_LABELS,
  engineReadiness,
  parseAnchorVideos,
  pendingRoles,
  readyVideos,
  skipPendingAnchors,
  type AnchorEngine,
  type AnchorVideos,
} from "@/lib/bulletin/avatar";
import { pollDidJobs, submitDidJobs } from "@/lib/bulletin/avatar/did";
import { triggerKaggleRun } from "@/lib/bulletin/avatar/kaggle-trigger";
import { composeBulletinVideo } from "@/lib/bulletin/compose";
import { geminiConfigOf } from "@/lib/bulletin/gemini-tts";
import { bulletinCaption, bulletinScriptOf, publishBulletin } from "@/lib/bulletin/publish";
import {
  ANCHOR_ROLES,
  buildBulletinScript,
  bulletinAnchorRole,
  bulletinIntro,
  bulletinOutro,
  normalizeItem,
  scriptSegments,
  scriptToText,
  type AnchorRole,
  type BulletinScript,
  type BulletinScriptItem,
} from "@/lib/bulletin/script";
import { bulletinCandidates, loadDraftsByIds, pickDistinct, selectBulletinDrafts } from "@/lib/bulletin/select";
import {
  answerCallback,
  bulletinKeyboard,
  bulletinSummaryText,
  editBulletinMessage,
  emptyKeyboard,
  sendBulletinForApproval,
  sendBulletinText,
} from "@/lib/bulletin/telegram";
import { istanbulDate, istanbulDateTime, minutesOf, nowMinutes, turkishLongDate } from "@/lib/bulletin/time";
import { parseAnchorAudio, synthesizeBulletin, type SegmentTiming, type WordTiming } from "@/lib/bulletin/tts";
import { withIdentityDefaults } from "@/lib/prompt";
import { getAiRuntime } from "@/lib/workspace";

export const PRODUCING_STATUSES = ["selecting", "scripted", "voiced", "avatar_pending", "avatar_ready", "rendered"];
const MAX_STAGE_ATTEMPTS = 3;
/** Yayın saatinden bu kadar dakika sonra hâlâ üretilmemişse o gün için vazgeçilir. */
const LATE_CUTOFF_MINUTES = 180;
/** D-ID işi gönderildikten sonra üretim içinde en fazla bu kadar beklenir; kalanını cron sürdürür. */
const DID_INLINE_WAIT_MS = 4 * 60 * 1000;
const DID_POLL_MS = 15 * 1000;

export type AnchorPlan = { engine: AnchorEngine | "none"; roles: AnchorRole[]; reason: string };

/** Spikersiz yedeğe geçiş saati (yayın - bulletinFallbackMinutes), dakika. */
export function fallbackMinute(workspace: Workspace, date: string) {
  const { publishMin } = bulletinSchedule(workspace, date);
  return Math.max(0, publishMin - Math.max(5, workspace.bulletinFallbackMinutes || 30));
}

/** Ana spiker (Kaggle) için süre doldu mu? Geçmiş tarihlerde her zaman dolmuştur. */
export function fallbackDue(workspace: Workspace, date: string, now = new Date()) {
  const today = istanbulDate(now);
  if (date < today) return true;
  if (date > today) return false;
  return nowMinutes(now) >= fallbackMinute(workspace, date);
}

/**
 * Günün spikeri konuşturulacak mı: ayar, motorun hazır olması, kamera sesi ve o spikerin referans görseli.
 * Görsel yoksa kamera parçalarında haber görüntüsü gösterilir.
 */
export async function planAnchors(workspace: Workspace, bulletin: Bulletin): Promise<AnchorPlan> {
  if (workspace.bulletinAnchorMode === "none") return { engine: "none", roles: [], reason: "Spiker ayarı: yok" };
  if (fallbackDue(workspace, bulletin.date)) {
    return { engine: "none", roles: [], reason: "yedeğe geçiş saati geçmiş; spikersiz devam" };
  }
  const readiness = engineReadiness(workspace);
  if (!readiness.ok) return { engine: "none", roles: [], reason: readiness.missing.join("; ") };
  const audio = parseAnchorAudio(bulletin.anchorAudio);
  const roles: AnchorRole[] = [];
  const missing: string[] = [];
  for (const role of ANCHOR_ROLES) {
    if (!audio[role]) continue;
    const image = await anchorImageInfo(workspace.id, role);
    if (!image.exists) missing.push(`bugünün spikeri (${role === "female" ? "kadın" : "erkek"}) görseli yüklenmemiş`);
    else roles.push(role);
  }
  return { engine: roles.length ? readiness.engine : "none", roles, reason: missing.join("; ") };
}

export type LogEntry = { at: string; step: string; level: "info" | "warn" | "error"; message: string };

type TickResult = {
  workspaceId: string;
  date: string;
  status: string;
  action: string;
  error?: string;
};

const locks = new Map<string, Promise<unknown>>();

async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(fn);
  locks.set(key, current);
  try {
    return await current;
  } finally {
    if (locks.get(key) === current) locks.delete(key);
  }
}

export function isWorkspaceBusy(key: string) {
  return locks.has(key);
}

export function parseLog(raw: string): LogEntry[] {
  try {
    const data = JSON.parse(raw || "[]");
    return Array.isArray(data) ? (data as LogEntry[]) : [];
  } catch {
    return [];
  }
}

async function appendLog(id: string, step: string, level: LogEntry["level"], message: string) {
  const current = await prisma.bulletin.findUnique({ where: { id }, select: { log: true } });
  const log = parseLog(current?.log || "[]");
  log.push({ at: new Date().toISOString(), step, level, message: message.slice(0, 600) });
  await prisma.bulletin.update({ where: { id }, data: { log: JSON.stringify(log.slice(-60)) } });
}

function stageAttempts(bulletin: Bulletin, step: string) {
  return parseLog(bulletin.log).filter((entry) => entry.step === step && entry.level === "error").length;
}

export function bulletinSchedule(workspace: Workspace, date: string) {
  const publishMin = minutesOf(workspace.bulletinTime) ?? 19 * 60;
  const prepareMin = Math.max(0, publishMin - Math.max(10, workspace.bulletinPrepareMinutes || 75));
  return {
    publishMin,
    prepareMin,
    publishAt: istanbulDateTime(date, publishMin),
  };
}

function scriptWithItems(workspace: Workspace, date: string, items: BulletinScriptItem[]): BulletinScript {
  return { anchor: bulletinAnchorRole(date), intro: bulletinIntro(workspace, date), items, outro: bulletinOutro(workspace) };
}

function parseIds(raw: string): string[] {
  try {
    const data = JSON.parse(raw || "[]");
    return Array.isArray(data) ? data.map(String) : [];
  } catch {
    return [];
  }
}

async function fail(id: string, step: string, message: string, workspace: Workspace, notify: boolean) {
  await appendLog(id, step, "error", message);
  await prisma.bulletin.update({ where: { id }, data: { status: "failed", error: message } });
  if (notify) {
    await sendBulletinText(workspace, `Bülten üretilemedi\n\n${message}\n\nPanelden Yeniden üret diyebilirsin.`).catch(() => undefined);
  }
}

function roleWord(role: AnchorRole) {
  return role === "female" ? "kadın" : "erkek";
}

/**
 * Spiker videoları zamanında gelmedi: bekleyen roller atlanır. Gelen spiker kullanılır, gelmeyenin
 * kamera parçalarında haber görüntüsü gösterilir; hiçbiri yoksa bülten görüntü + dış sesle çıkar.
 */
async function fallbackAnchors(bulletin: Bulletin, workspace: Workspace, reason: string): Promise<Bulletin> {
  const skipped = await skipPendingAnchors(bulletin.id, reason);
  const updated = await prisma.bulletin.update({
    where: { id: bulletin.id },
    data: { status: "avatar_ready", avatarFallbackAt: new Date() },
  });
  const ready = Object.keys(readyVideos(parseAnchorVideos(updated.anchorVideos))) as AnchorRole[];
  const missingText = skipped.map(roleWord).join(" ve ");
  const outcome = ready.length
    ? `${ready.map(roleWord).join(" ve ")} spikerle devam; ${missingText || "eksik"} spikerin yerine haber görüntüsü.`
    : "Spikersiz (haber görüntüsü + dış ses) devam.";
  await appendLog(bulletin.id, "spiker", "warn", `Spiker videosu gelmedi (${reason}). ${outcome}`);
  await sendBulletinText(workspace, `Bülten: ${missingText || "spiker"} videosu gelmedi (${reason}). ${outcome}`).catch(
    () => undefined,
  );
  return updated;
}

/** D-ID'yi kısa aralıklarla sorgular; hepsi bitince veya süre dolunca döner. */
async function waitForDid(bulletinId: string, workspace: Workspace, maxMs: number) {
  const started = Date.now();
  for (;;) {
    const messages = await pollDidJobs(bulletinId, workspace);
    for (const message of messages) await appendLog(bulletinId, "spiker", /başarısız|hata/i.test(message) ? "warn" : "info", message);
    const row = await prisma.bulletin.findUniqueOrThrow({ where: { id: bulletinId } });
    if (!pendingRoles(parseAnchorVideos(row.anchorVideos)).length) return row;
    if (Date.now() - started + DID_POLL_MS > maxMs) return row;
    await new Promise((resolve) => setTimeout(resolve, DID_POLL_MS));
  }
}

/** Üretim adımlarını mevcut durumdan devam ettirir; her adım DB'ye yazılır. */
async function produce(bulletinId: string, workspace: Workspace): Promise<Bulletin> {
  let bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id: bulletinId } });

  // 1) Seçim + metin
  if (bulletin.status === "selecting") {
    const step = "secim";
    try {
      let draftIds = parseIds(bulletin.draftIds);
      const count = Math.max(1, workspace.bulletinNewsCount || 5);
      if (draftIds.length < count) {
        const selected = await selectBulletinDrafts(workspace.id, bulletin.date, count);
        if (!selected.ok) {
          await appendLog(bulletin.id, step, "error", selected.reason);
          await prisma.bulletin.update({ where: { id: bulletin.id }, data: { status: "failed", error: selected.reason } });
          await sendBulletinText(workspace, `Bugün bülten için yeterli haber yok (${selected.found}/${count}). Bülten üretilmedi.`).catch(
            () => undefined,
          );
          return prisma.bulletin.findUniqueOrThrow({ where: { id: bulletin.id } });
        }
        draftIds = selected.drafts.map((draft) => draft.id);
        await appendLog(
          bulletin.id,
          step,
          "info",
          `${draftIds.length} haber seçildi${selected.fromPreviousDay ? ` (${selected.fromPreviousDay} tanesi önceki günden)` : ""}.`,
        );
      }
      const drafts = await loadDraftsByIds(draftIds);
      const runtime = await getAiRuntime(workspace.id);
      const built = await buildBulletinScript({ workspace, drafts, runtime, date: bulletin.date });
      if (built.warning) await appendLog(bulletin.id, "metin", "warn", built.warning);
      await appendLog(bulletin.id, "metin", "info", `Metin hazır (${built.provider === "ai" ? "yapay zeka" : "yedek"}).`);
      bulletin = await prisma.bulletin.update({
        where: { id: bulletin.id },
        data: {
          draftIds: JSON.stringify(draftIds),
          script: JSON.stringify(built.script),
          scriptText: scriptToText(built.script),
          status: "scripted",
          error: "",
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Seçim/metin hatası";
      if (stageAttempts(bulletin, step) + 1 >= MAX_STAGE_ATTEMPTS) {
        await fail(bulletin.id, step, message, workspace, true);
      } else {
        await appendLog(bulletin.id, step, "error", message);
        await prisma.bulletin.update({ where: { id: bulletin.id }, data: { error: message } });
      }
      return prisma.bulletin.findUniqueOrThrow({ where: { id: bulletin.id } });
    }
  }

  // 2) Ses: her parça kendi spikerinin sesiyle; spiker başına kamera sesi ayrıca çıkarılır
  if (bulletin.status === "scripted") {
    const step = "ses";
    try {
      const script = bulletinScriptOf(bulletin);
      const tts = await synthesizeBulletin({
        bulletinId: bulletin.id,
        segments: scriptSegments(script),
        prefer: workspace.ttsProvider === "gemini" ? "gemini" : undefined,
        gemini: workspace.ttsProvider === "gemini" ? await geminiConfigOf(workspace) : null,
      });
      for (const warning of tts.warnings) await appendLog(bulletin.id, step, "warn", warning);
      await appendLog(bulletin.id, step, "info", `Ses hazır: ${tts.provider} · ${tts.voice} · ${tts.duration.toFixed(1)} sn.`);
      const target = workspace.bulletinDurationSec || 45;
      if (tts.duration > target * 1.3) {
        await appendLog(bulletin.id, step, "warn", `Ses ${tts.duration.toFixed(0)} sn; hedef ${target} sn. Metni kısaltmayı düşün.`);
      }
      bulletin = await prisma.bulletin.update({
        where: { id: bulletin.id },
        data: {
          ttsProvider: tts.provider,
          voice: tts.voice,
          audioPath: tts.audioPath,
          wordTimings: JSON.stringify({ duration: tts.duration, words: tts.words, segments: tts.segments }),
          anchorAudio: JSON.stringify(tts.anchorAudio),
          anchorVideos: "{}",
          avatarProvider: "none",
          avatarVideoPath: "",
          status: "voiced",
          error: "",
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Ses hatası";
      if (stageAttempts(bulletin, step) + 1 >= MAX_STAGE_ATTEMPTS) await fail(bulletin.id, step, message, workspace, true);
      else {
        await appendLog(bulletin.id, step, "error", message);
        await prisma.bulletin.update({ where: { id: bulletin.id }, data: { error: message } });
      }
      return prisma.bulletin.findUniqueOrThrow({ where: { id: bulletin.id } });
    }
  }

  // 3) Spiker planı: konuşturulacak roller motora (Kaggle kuyruğu / D-ID) gönderilir
  if (bulletin.status === "voiced") {
    const plan = await planAnchors(workspace, bulletin);
    if (!plan.roles.length || plan.engine === "none") {
      if (workspace.bulletinAnchorMode !== "none") {
        await appendLog(
          bulletin.id,
          "spiker",
          "warn",
          `Spiker kullanılmayacak: ${plan.reason || "hazır spiker yok"}. Görüntü + dış sesle devam.`,
        );
      }
      bulletin = await prisma.bulletin.update({
        where: { id: bulletin.id },
        data: { status: "avatar_ready", avatarProvider: "none", anchorVideos: "{}" },
      });
    } else {
      const now = new Date().toISOString();
      const videos: AnchorVideos = {};
      for (const role of plan.roles) videos[role] = { status: "pending", at: now };
      bulletin = await prisma.bulletin.update({
        where: { id: bulletin.id },
        data: {
          status: "avatar_pending",
          avatarProvider: plan.engine,
          anchorVideos: JSON.stringify(videos),
          avatarClaimedAt: null,
          avatarJobError: "",
        },
      });
      const fb = fallbackMinute(workspace, bulletin.date);
      const hhmm = `${String(Math.floor(fb / 60)).padStart(2, "0")}:${String(fb % 60).padStart(2, "0")}`;
      await appendLog(
        bulletin.id,
        "spiker",
        "info",
        `${plan.roles.map(roleWord).join(" + ")} spiker ${ENGINE_LABELS[plan.engine]} ile üretilecek (yedeğe geçiş ${hhmm}).${
          plan.reason ? ` Not: ${plan.reason}.` : ""
        }`,
      );
      if (plan.engine === "kaggle") {
        // Kaggle'ın zamanlayıcısında saat yok; not defteri iş kuyruğa girdiği anda panelden başlatılır.
        const started = await triggerKaggleRun(workspace);
        await appendLog(bulletin.id, "kaggle", started.ok ? "info" : "warn", started.ok ? `Kaggle not defteri başlatıldı. ${started.message}` : started.message);
        if (!started.ok) {
          await sendBulletinText(workspace, `Kaggle not defteri başlatılamadı; spiker videosu gelmezse bülten haber görüntüsüyle çıkar.\n${started.message}`).catch(() => undefined);
        }
      }
      if (plan.engine === "did") {
        for (const message of await submitDidJobs(bulletin.id, workspace)) {
          await appendLog(bulletin.id, "spiker", /hata/i.test(message) ? "warn" : "info", message);
        }
        bulletin = await waitForDid(bulletin.id, workspace, DID_INLINE_WAIT_MS);
      }
    }
  }

  // 3b) Spiker bekleniyor: hepsi bittiyse montaj; süre dolduysa gelenlerle devam
  if (bulletin.status === "avatar_pending") {
    if (bulletin.avatarProvider === "did") bulletin = await waitForDid(bulletin.id, workspace, 0);
    if (!pendingRoles(parseAnchorVideos(bulletin.anchorVideos)).length) {
      bulletin = await prisma.bulletin.update({ where: { id: bulletin.id }, data: { status: "avatar_ready" } });
    } else if (fallbackDue(workspace, bulletin.date)) {
      bulletin = await fallbackAnchors(bulletin, workspace, "süre doldu");
    } else {
      return bulletin;
    }
  }

  // 4) Montaj
  if (bulletin.status === "avatar_ready") {
    const step = "montaj";
    try {
      const script = bulletinScriptOf(bulletin);
      const timings = JSON.parse(bulletin.wordTimings || "{}") as {
        duration?: number;
        words?: WordTiming[];
        segments?: SegmentTiming[];
      };
      const drafts = await loadDraftsByIds(parseIds(bulletin.draftIds));
      const audio = parseAnchorAudio(bulletin.anchorAudio);
      const videos = readyVideos(parseAnchorVideos(bulletin.anchorVideos));
      const anchors: Parameters<typeof composeBulletinVideo>[0]["anchors"] = {};
      for (const role of ANCHOR_ROLES) {
        const file = videos[role];
        const track = audio[role];
        if (file && track) anchors[role] = { videoPath: file, clips: track.clips };
      }
      const composed = await composeBulletinVideo({
        bulletinId: bulletin.id,
        date: bulletin.date,
        workspace,
        script,
        drafts,
        audioPath: bulletin.audioPath,
        audioDuration: Number(timings.duration || 0),
        words: Array.isArray(timings.words) ? timings.words : [],
        segments: Array.isArray(timings.segments) ? timings.segments : [],
        anchors,
      });
      await appendLog(
        bulletin.id,
        step,
        "info",
        `Video hazır: ${composed.duration.toFixed(1)} sn · spiker: ${
          composed.anchorRoles.length ? composed.anchorRoles.map(roleWord).join(" + ") : "yok"
        } · görüntü: ${composed.brollKinds.join(", ") || "yok"}.`,
      );
      bulletin = await prisma.bulletin.update({
        where: { id: bulletin.id },
        data: {
          finalVideoPath: composed.videoPath,
          avatarProvider: composed.anchorRoles.length ? bulletin.avatarProvider : "none",
          status: "rendered",
          error: "",
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Montaj hatası";
      if (stageAttempts(bulletin, step) + 1 >= MAX_STAGE_ATTEMPTS) await fail(bulletin.id, step, message, workspace, true);
      else {
        await appendLog(bulletin.id, step, "error", message);
        await prisma.bulletin.update({ where: { id: bulletin.id }, data: { error: message } });
      }
      return prisma.bulletin.findUniqueOrThrow({ where: { id: bulletin.id } });
    }
  }

  // 5) Telegram'a onay
  if (bulletin.status === "rendered") {
    const script = bulletinScriptOf(bulletin);
    const { publishAt } = bulletinSchedule(workspace, bulletin.date);
    const head = workspace.bulletinAutoPublish
      ? `Bülten hazır, ${workspace.bulletinTime}'da otomatik yayınlanacak`
      : `Bülten onay bekliyor · ${workspace.bulletinTime}'da yayın`;
    const sent = await sendBulletinForApproval(workspace, bulletin, script, head).catch((error) => ({
      ok: false as const,
      messageId: "",
      error: error instanceof Error ? error.message : "Telegram hatası",
    }));
    if (!sent.ok) await appendLog(bulletin.id, "telegram", "warn", sent.error);
    else await appendLog(bulletin.id, "telegram", "info", "Onay mesajı gönderildi.");
    bulletin = await prisma.bulletin.update({
      where: { id: bulletin.id },
      data: {
        status: "awaiting_approval",
        telegramMessageId: sent.ok ? sent.messageId : bulletin.telegramMessageId,
        scheduledFor: publishAt,
      },
    });
  }

  return bulletin;
}

async function doPublish(bulletinId: string, workspace: Workspace, reason: string): Promise<Bulletin> {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id: bulletinId } });
  if (!bulletin.finalVideoPath) {
    await appendLog(bulletin.id, "yayin", "error", "Video yok, yayın yapılamadı.");
    return bulletin;
  }
  const script = bulletinScriptOf(bulletin);
  const identity = withIdentityDefaults(workspace);
  const caption = bulletinCaption(script, identity.brand, turkishLongDate(bulletin.date));
  await appendLog(bulletin.id, "yayin", "info", `Yayın başladı (${reason}).`);
  const result = await publishBulletin(bulletin, workspace, caption);
  const anyPosted = Boolean(result.instagramPostId || result.instagramStoryId || result.facebookPostId);
  const complete = Boolean(result.instagramPostId && result.instagramStoryId && result.facebookPostId);
  const updated = await prisma.bulletin.update({
    where: { id: bulletin.id },
    data: {
      instagramPostId: result.instagramPostId,
      instagramStoryId: result.instagramStoryId,
      facebookPostId: result.facebookPostId,
      error: result.error,
      status: anyPosted ? "published" : bulletin.status === "awaiting_approval" ? "approved" : bulletin.status,
      publishedAt: anyPosted ? bulletin.publishedAt || new Date() : bulletin.publishedAt,
    },
  });
  await appendLog(bulletin.id, "yayin", result.error ? "warn" : "info", result.error || "Tüm kanallara gitti.");
  const parts = [
    `Reels: ${result.instagramPostId ? "gitti" : "gitmedi"}`,
    `Hikaye: ${result.instagramStoryId ? "gitti" : "gitmedi"}`,
    `Facebook: ${result.facebookPostId ? "gitti" : "gitmedi"}`,
    result.error,
  ].filter(Boolean);
  const text = bulletinSummaryText(
    updated,
    script,
    complete ? "Bülten yayınlandı" : anyPosted ? "Bülten kısmen yayınlandı" : "Bülten yayınlanamadı",
  );
  await editBulletinMessage(
    workspace,
    updated.telegramMessageId,
    `${text}\n\n${parts.join("\n")}`,
    complete ? emptyKeyboard() : bulletinKeyboard(updated.id, { retry: true }),
  ).catch(() => undefined);
  if (!updated.telegramMessageId) {
    await sendBulletinText(workspace, `${text}\n\n${parts.join("\n")}`).catch(() => undefined);
  }
  return prisma.bulletin.findUniqueOrThrow({ where: { id: bulletin.id } });
}

/** Her 5 dakikada bir cron'dan çağrılır. */
export async function runBulletinTick(
  workspace: Workspace,
  now = new Date(),
  opts?: { force?: boolean; date?: string },
): Promise<TickResult> {
  const date = opts?.date || istanbulDate(now);
  if (isWorkspaceBusy(workspace.id)) {
    return { workspaceId: workspace.id, date, status: "", action: "mesgul" };
  }
  return withLock(workspace.id, async () => {
    const { publishMin, prepareMin, publishAt } = bulletinSchedule(workspace, date);
    const minutes = nowMinutes(now);
    let bulletin = await prisma.bulletin.findUnique({ where: { workspaceId_date: { workspaceId: workspace.id, date } } });

    if (!bulletin) {
      const inWindow = minutes >= prepareMin && minutes <= publishMin + LATE_CUTOFF_MINUTES;
      if (!opts?.force && !inWindow) {
        return { workspaceId: workspace.id, date, status: "", action: minutes < prepareMin ? "erken" : "gec" };
      }
      bulletin = await prisma.bulletin.create({
        data: { workspaceId: workspace.id, date, status: "selecting", scheduledFor: publishAt },
      });
      await appendLog(bulletin.id, "baslangic", "info", opts?.force ? "Elle başlatıldı." : `Hazırlık saati (${workspace.bulletinTime} - ${workspace.bulletinPrepareMinutes} dk).`);
    }

    if (PRODUCING_STATUSES.includes(bulletin.status)) {
      const result = await produce(bulletin.id, workspace);
      return { workspaceId: workspace.id, date, status: result.status, action: "uretim", error: result.error || undefined };
    }

    const timeToPublish = opts?.force || minutes >= publishMin;
    if (bulletin.status === "approved" && timeToPublish) {
      const result = await doPublish(bulletin.id, workspace, "onaylı, saat geldi");
      return { workspaceId: workspace.id, date, status: result.status, action: "yayin", error: result.error || undefined };
    }

    if (bulletin.status === "awaiting_approval" && minutes >= publishMin) {
      if (workspace.bulletinAutoPublish) {
        const result = await doPublish(bulletin.id, workspace, "otomatik yayın");
        return { workspaceId: workspace.id, date, status: result.status, action: "oto-yayin", error: result.error || undefined };
      }
      if (!bulletin.reminderSentAt) {
        await sendBulletinText(
          workspace,
          `Bülten yayın saati geldi (${workspace.bulletinTime}) ama onay yok. Telegram'daki bülten mesajından Yayınla'ya bas veya panelden onayla.`,
        ).catch(() => undefined);
        await prisma.bulletin.update({ where: { id: bulletin.id }, data: { reminderSentAt: new Date() } });
        return { workspaceId: workspace.id, date, status: bulletin.status, action: "hatirlatma" };
      }
    }

    return { workspaceId: workspace.id, date, status: bulletin.status, action: "bekle", error: bulletin.error || undefined };
  });
}

export async function runAllBulletinTicks(now = new Date(), opts?: { force?: boolean; workspaceId?: string }) {
  const workspaces = await prisma.workspace.findMany({
    where: opts?.workspaceId ? { id: opts.workspaceId } : { bulletinEnabled: true },
  });
  const results: TickResult[] = [];
  for (const workspace of workspaces) {
    try {
      results.push(await runBulletinTick(workspace, now, opts));
    } catch (error) {
      results.push({
        workspaceId: workspace.id,
        date: istanbulDate(now),
        status: "",
        action: "hata",
        error: error instanceof Error ? error.message : "Bülten adımı başarısız",
      });
    }
  }
  return { workspaces: workspaces.length, results };
}

export type RunMode = { background?: boolean };

/**
 * Üretimi iş akışı kilidi altında başlatır. background=true ise beklemez, mevcut kaydı döner
 * (panel 8 sn'de bir yeniler); hata günlüğe yazılır.
 */
async function startProduction(id: string, workspace: Workspace, mode?: RunMode): Promise<Bulletin> {
  const job = withLock(workspace.id, () => produce(id, workspace));
  if (!mode?.background) return job;
  job.catch(async (error) => {
    const message = error instanceof Error ? error.message : "Üretim başarısız";
    await appendLog(id, "uretim", "error", message).catch(() => undefined);
    await prisma.bulletin.update({ where: { id }, data: { status: "failed", error: message } }).catch(() => undefined);
  });
  return prisma.bulletin.findUniqueOrThrow({ where: { id } });
}

function ensureNotBusy(workspaceId: string) {
  if (isWorkspaceBusy(workspaceId)) {
    throw new Error("Bu iş akışında bülten üretimi sürüyor; bitmesini bekle.");
  }
}

/** Dış kaynaktan (Kaggle yüklemesi) sonra üretimi kaldığı yerden arka planda sürdür. */
export async function resumeProduction(id: string) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  return startProduction(id, workspace, { background: true });
}

/** Panelden "Beklemeyi bırak": gelen spikerlerle, gelmeyenin yerine haber görüntüsüyle montaja geç. */
export async function fallbackNow(id: string, mode?: RunMode) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  if (bulletin.status !== "avatar_pending") throw new Error("Bülten şu an spiker beklemiyor.");
  ensureNotBusy(workspace.id);
  await fallbackAnchors(bulletin, workspace, "elle beklemeden çıkıldı");
  return startProduction(id, workspace, mode);
}

/** Panelden "Şimdi üret": bugünün bülteni yoksa oluşturur, varsa sıfırlayıp yeniden üretir. */
export async function generateNow(workspaceId: string, date = istanbulDate(), mode?: RunMode) {
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const existing = await prisma.bulletin.findUnique({ where: { workspaceId_date: { workspaceId, date } } });
  if (existing) return regenerateBulletin(existing.id, { keepDrafts: false }, mode);
  ensureNotBusy(workspaceId);
  const { publishAt } = bulletinSchedule(workspace, date);
  const created = await prisma.bulletin.create({
    data: { workspaceId, date, status: "selecting", scheduledFor: publishAt },
  });
  await appendLog(created.id, "baslangic", "info", "Elle başlatıldı.");
  return startProduction(created.id, workspace, mode);
}

export async function regenerateBulletin(
  id: string,
  opts?: { keepDrafts?: boolean; keepScript?: boolean },
  mode?: RunMode,
) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  if (bulletin.status === "published") throw new Error("Yayınlanmış bülten yeniden üretilemez");
  ensureNotBusy(workspace.id);
  const keepScript = Boolean(opts?.keepScript && bulletin.script && bulletin.script !== "{}");
  await prisma.bulletin.update({
    where: { id },
    data: {
      status: keepScript ? "scripted" : "selecting",
      draftIds: opts?.keepDrafts || keepScript ? bulletin.draftIds : "[]",
      script: keepScript ? bulletin.script : "{}",
      scriptText: keepScript ? bulletin.scriptText : "",
      audioPath: "",
      wordTimings: "[]",
      avatarVideoPath: "",
      avatarProvider: "none",
      avatarClaimedAt: null,
      avatarFallbackAt: null,
      avatarJobError: "",
      anchorAudio: "{}",
      anchorVideos: "{}",
      finalVideoPath: "",
      error: "",
      reminderSentAt: null,
      log: "[]",
    },
  });
  await appendLog(
    id,
    "baslangic",
    "info",
    keepScript ? "Ses ve video yeniden üretiliyor." : opts?.keepDrafts ? "Metin, ses ve video yeniden üretiliyor." : "Haberler yeniden seçiliyor.",
  );
  if (bulletin.telegramMessageId) {
    await editBulletinMessage(workspace, bulletin.telegramMessageId, "Yeniden üretiliyor…").catch(() => undefined);
  }
  return startProduction(id, workspace, mode);
}

export async function updateBulletinScript(id: string, items: Partial<BulletinScriptItem>[], mode?: RunMode) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  if (bulletin.status === "published") throw new Error("Yayınlanmış bülten düzenlenemez");
  ensureNotBusy(workspace.id);
  const drafts = await loadDraftsByIds(parseIds(bulletin.draftIds));
  const current = bulletinScriptOf(bulletin);
  const nextItems = drafts.map((draft) => {
    const incoming = items.find((item) => item.draftId === draft.id);
    const existing = current.items.find((item) => item.draftId === draft.id);
    return normalizeItem(draft, { ...existing, ...incoming });
  });
  const script = scriptWithItems(workspace, bulletin.date, nextItems);
  await prisma.bulletin.update({
    where: { id },
    data: { script: JSON.stringify(script), scriptText: scriptToText(script) },
  });
  await appendLog(id, "metin", "info", "Metin panelden düzenlendi.");
  return regenerateBulletin(id, { keepScript: true }, mode);
}

export async function replaceBulletinDraft(id: string, fromDraftId: string, toDraftId: string, mode?: RunMode) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  if (bulletin.status === "published") throw new Error("Yayınlanmış bülten düzenlenemez");
  ensureNotBusy(bulletin.workspaceId);
  const ids = parseIds(bulletin.draftIds);
  const index = ids.indexOf(fromDraftId);
  if (index < 0) throw new Error("Değiştirilecek haber bültende yok");
  if (ids.includes(toDraftId)) throw new Error("Bu haber zaten bültende");
  const [target] = await loadDraftsByIds([toDraftId]);
  if (!target) throw new Error("Yeni haber bulunamadı");
  ids[index] = toDraftId;
  await prisma.bulletin.update({ where: { id }, data: { draftIds: JSON.stringify(ids) } });
  await appendLog(id, "secim", "info", `Haber değiştirildi: ${target.title.slice(0, 80)}`);
  return regenerateBulletin(id, { keepDrafts: true }, mode);
}

export async function bulletinCandidateList(workspaceId: string, date: string, count: number) {
  const { all } = await bulletinCandidates(workspaceId, date);
  const distinct = pickDistinct(all, Math.max(count * 4, 20));
  return distinct.map((draft) => ({
    id: draft.id,
    title: draft.title,
    topicHint: draft.topicHint,
    qualityScore: draft.rawItem?.qualityScore || 0,
    sourceName: draft.sourceName,
    updatedAt: draft.updatedAt,
  }));
}

export async function approveBulletin(id: string, opts?: { publishNow?: boolean }) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  return withLock(workspace.id, async () => {
    const live = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
    if (!["awaiting_approval", "approved", "published"].includes(live.status)) {
      throw new Error("Bülten henüz hazır değil");
    }
    if (!live.finalVideoPath) throw new Error("Bülten videosu yok");
    const { publishMin } = bulletinSchedule(workspace, live.date);
    const timePassed = nowMinutes() >= publishMin || istanbulDate() > live.date;
    if (opts?.publishNow || timePassed) {
      return doPublish(id, workspace, opts?.publishNow ? "elle yayın" : "onay, saat geçmiş");
    }
    const updated = await prisma.bulletin.update({ where: { id }, data: { status: "approved", error: "" } });
    await appendLog(id, "onay", "info", `Onaylandı; ${workspace.bulletinTime}'da yayınlanacak.`);
    const script = bulletinScriptOf(updated);
    await editBulletinMessage(
      workspace,
      updated.telegramMessageId,
      bulletinSummaryText(updated, script, `Onaylandı · ${workspace.bulletinTime}'da yayınlanacak`),
      emptyKeyboard(),
    ).catch(() => undefined);
    return prisma.bulletin.findUniqueOrThrow({ where: { id } });
  });
}

export async function rejectBulletin(id: string, reason = "Reddedildi") {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  if (bulletin.status === "published") throw new Error("Yayınlanmış bülten reddedilemez");
  const updated = await prisma.bulletin.update({ where: { id }, data: { status: "rejected", error: reason } });
  await appendLog(id, "onay", "info", reason);
  await editBulletinMessage(
    workspace,
    updated.telegramMessageId,
    bulletinSummaryText(updated, bulletinScriptOf(updated), "Reddedildi"),
    emptyKeyboard(),
  ).catch(() => undefined);
  return prisma.bulletin.findUniqueOrThrow({ where: { id } });
}

/** Telegram inline buton işleyicisi (bo / bn / br). lib/telegram.ts dinamik import ile çağırır. */
export async function handleBulletinTelegramAction(
  workspace: Workspace,
  action: string,
  bulletinId: string,
  query: { id: string; message?: { message_id?: number } },
) {
  const token = workspace.telegramBotToken;
  const bulletin = await prisma.bulletin.findUnique({ where: { id: bulletinId } });
  if (!bulletin || bulletin.workspaceId !== workspace.id) {
    await answerCallback(token, query.id, "Bülten bulunamadı", true);
    return;
  }
  if (action === "bn") {
    if (bulletin.status === "published") {
      await answerCallback(token, query.id, "Bülten zaten yayınlandı", true);
      return;
    }
    await answerCallback(token, query.id, "Reddedildi");
    await rejectBulletin(bulletin.id, "Telegram'dan reddedildi");
    return;
  }
  if (action === "br") {
    if (bulletin.status === "published") {
      await answerCallback(token, query.id, "Yayınlanmış bülten yeniden üretilemez", true);
      return;
    }
    await answerCallback(token, query.id, "Yeniden üretiliyor…");
    try {
      await regenerateBulletin(bulletin.id, { keepDrafts: true });
    } catch (error) {
      await sendBulletinText(workspace, `Yeniden üretim başarısız: ${error instanceof Error ? error.message : "hata"}`).catch(() => undefined);
    }
    return;
  }
  if (action === "bo") {
    if (!["awaiting_approval", "approved", "published"].includes(bulletin.status) || !bulletin.finalVideoPath) {
      await answerCallback(token, query.id, "Bülten henüz hazır değil", true);
      return;
    }
    const { publishMin } = bulletinSchedule(workspace, bulletin.date);
    const now = nowMinutes() >= publishMin || istanbulDate() > bulletin.date;
    await answerCallback(token, query.id, now ? "Yayınlanıyor…" : `Onaylandı, ${workspace.bulletinTime}'da gider`);
    try {
      await approveBulletin(bulletin.id, { publishNow: bulletin.status === "published" });
    } catch (error) {
      await sendBulletinText(workspace, `Yayın başarısız: ${error instanceof Error ? error.message : "hata"}`).catch(() => undefined);
    }
  }
}

/** /bulten komutu: bugünün bültenini yeniden gönderir. */
export async function resendTodayBulletin(workspace: Workspace) {
  const date = istanbulDate();
  const bulletin = await prisma.bulletin.findUnique({ where: { workspaceId_date: { workspaceId: workspace.id, date } } });
  if (!bulletin) {
    await sendBulletinText(workspace, "Bugün için bülten yok. Hazırlık saatinde otomatik başlar; panelden Şimdi üret de diyebilirsin.");
    return;
  }
  if (!bulletin.finalVideoPath) {
    await sendBulletinText(workspace, `Bülten durumu: ${bulletin.status}${bulletin.error ? `\n${bulletin.error}` : ""}`);
    return;
  }
  const sent = await sendBulletinForApproval(workspace, bulletin, bulletinScriptOf(bulletin), `Durum: ${bulletin.status}`);
  if (sent.ok && sent.messageId) {
    await prisma.bulletin.update({ where: { id: bulletin.id }, data: { telegramMessageId: sent.messageId } });
  }
}
