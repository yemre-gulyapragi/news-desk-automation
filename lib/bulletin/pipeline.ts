import type { Bulletin, Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { anchorNotReadyReason, anchorStatus, renderWav2lipAnchor } from "@/lib/bulletin/anchor";
import { composeBulletinVideo } from "@/lib/bulletin/compose";
import { bulletinCaption, bulletinScriptOf, publishBulletin } from "@/lib/bulletin/publish";
import {
  buildBulletinScript,
  bulletinIntro,
  bulletinOutro,
  normalizeItem,
  scriptSegments,
  scriptToText,
  type BulletinScript,
  type BulletinScriptItem,
} from "@/lib/bulletin/script";
import { bulletinCandidates, loadDraftsByIds, pickDistinct, selectBulletinDrafts } from "@/lib/bulletin/select";
import {
  anchorNameFor,
  answerCallback,
  bulletinKeyboard,
  bulletinSummaryText,
  editBulletinMessage,
  emptyKeyboard,
  sendBulletinForApproval,
  sendBulletinText,
} from "@/lib/bulletin/telegram";
import { istanbulDate, istanbulDateTime, minutesOf, nowMinutes, turkishLongDate } from "@/lib/bulletin/time";
import { synthesizeBulletin, type SegmentTiming, type VoiceGender, type WordTiming } from "@/lib/bulletin/tts";
import { withIdentityDefaults } from "@/lib/prompt";
import { getAiRuntime } from "@/lib/workspace";

export const PRODUCING_STATUSES = ["selecting", "scripted", "voiced", "avatar_pending", "avatar_ready", "rendered"];
const MAX_STAGE_ATTEMPTS = 3;
/** YayÄ±n saatinden bu kadar dakika sonra hÃ¢lÃ¢ Ã¼retilmemiÅŸse o gÃ¼n iÃ§in vazgeÃ§ilir. */
const LATE_CUTOFF_MINUTES = 180;
/** YayÄ±na bu kadar dakikadan az kaldÄ±ysa CPU'da Wav2Lip denenmez, spikersiz devam edilir. */
const ANCHOR_MIN_MINUTES_LEFT = 15;

export type AnchorProvider = "kaggle" | "wav2lip" | "none";
export type AnchorPlan = { provider: AnchorProvider; gender: VoiceGender; reason: string };

/** Yedek spikere geÃ§iÅŸ saati (yayÄ±n - bulletinFallbackMinutes), dakika. */
export function fallbackMinute(workspace: Workspace, date: string) {
  const { publishMin } = bulletinSchedule(workspace, date);
  return Math.max(0, publishMin - Math.max(5, workspace.bulletinFallbackMinutes || 30));
}

/** Ana spiker (Kaggle) iÃ§in sÃ¼re doldu mu? GeÃ§miÅŸ tarihlerde her zaman dolmuÅŸtur. */
export function fallbackDue(workspace: Workspace, date: string, now = new Date()) {
  const today = istanbulDate(now);
  if (date < today) return true;
  if (date > today) return false;
  return nowMinutes(now) >= fallbackMinute(workspace, date);
}

/**
 * Spiker planÄ±: ayar + kurulum/baz video durumu + kalan sÃ¼re. TTS cinsiyeti buna gÃ¶re seÃ§ilir.
 * Ã–ncelik (auto): Kaggle ana spiker â†’ Wav2Lip yedek â†’ marka kartÄ±.
 * skipKaggle: yedeÄŸe dÃ¼ÅŸÃ¼lmÃ¼ÅŸ bÃ¼lten bir daha Kaggle'Ä± beklemez.
 */
export async function planAnchor(
  workspace: Workspace,
  date: string,
  opts?: { skipKaggle?: boolean },
): Promise<AnchorPlan> {
  const mode = workspace.bulletinAnchorMode || "auto";
  if (mode === "none") return { provider: "none", gender: "female", reason: "Spiker ayarÄ±: yok" };
  const status = await anchorStatus(workspace.id, workspace.kaggleJobToken).catch(() => null);
  if (!status) return { provider: "none", gender: "female", reason: "Spiker durumu okunamadÄ±" };

  if ((mode === "auto" || mode === "kaggle") && !opts?.skipKaggle) {
    if (status.kaggle.ok && !fallbackDue(workspace, date)) {
      return { provider: "kaggle", gender: "female", reason: "" };
    }
  }
  const kaggleNote =
    mode === "kaggle" || mode === "auto"
      ? opts?.skipKaggle
        ? "ana spiker gelmedi"
        : !status.kaggle.ok
          ? `ana spiker hazÄ±r deÄŸil (${status.kaggle.missing[0] || "eksik"})`
          : "ana spiker iÃ§in sÃ¼re geÃ§miÅŸ"
      : "";

  if (mode === "auto" || mode === "wav2lip" || mode === "kaggle") {
    const notReady = anchorNotReadyReason(status);
    if (notReady) {
      return { provider: "none", gender: "female", reason: [kaggleNote, `yedek: ${notReady}`].filter(Boolean).join("; ") };
    }
    if (date === istanbulDate()) {
      const { publishMin } = bulletinSchedule(workspace, date);
      const left = publishMin - nowMinutes();
      if (left >= 0 && left < ANCHOR_MIN_MINUTES_LEFT) {
        return { provider: "none", gender: "female", reason: `YayÄ±na ${left} dk kaldÄ±; Wav2Lip iÃ§in sÃ¼re yetersiz.` };
      }
    }
    return { provider: "wav2lip", gender: "male", reason: kaggleNote };
  }
  return { provider: "none", gender: "female", reason: "Spiker ayarÄ± tanÄ±nmadÄ±" };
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
  return { intro: bulletinIntro(workspace, date), items, outro: bulletinOutro(workspace) };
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
    await sendBulletinText(workspace, `BÃ¼lten Ã¼retilemedi\n\n${message}\n\nPanelden Yeniden Ã¼ret diyebilirsin.`).catch(() => undefined);
  }
}

/**
 * Ana spiker (Kaggle) gelmedi: yedek erkek spiker hazÄ±rsa ses erkekle yeniden Ã¼retilip Wav2Lip'e gidilir
 * (status scripted), deÄŸilse mevcut sesle spikersiz montaja geÃ§ilir (avatar_ready).
 */
async function fallbackToSecondary(bulletin: Bulletin, workspace: Workspace, reason: string): Promise<Bulletin> {
  const plan = await planAnchor(workspace, bulletin.date, { skipKaggle: true });
  const now = new Date();
  if (plan.provider === "wav2lip") {
    await appendLog(
      bulletin.id,
      "spiker",
      "warn",
      `Ana spiker gelmedi (${reason}); yedek erkek spikere geÃ§iliyor, ses erkekle yeniden Ã¼retilecek.`,
    );
    await sendBulletinText(
      workspace,
      `BÃ¼lten: ana spiker Kaggle'dan gelmedi (${reason}). Yedek erkek spikerle devam ediliyor.`,
    ).catch(() => undefined);
    return prisma.bulletin.update({
      where: { id: bulletin.id },
      data: {
        status: "scripted",
        avatarProvider: "wav2lip",
        avatarVideoPath: "",
        avatarFallbackAt: now,
        audioPath: "",
        wordTimings: "[]",
      },
    });
  }
  await appendLog(
    bulletin.id,
    "spiker",
    "warn",
    `Ana spiker gelmedi (${reason}); yedek de hazÄ±r deÄŸil (${plan.reason}). Spikersiz devam ediliyor.`,
  );
  await sendBulletinText(
    workspace,
    `BÃ¼lten: ana spiker Kaggle'dan gelmedi (${reason}); yedek spiker de hazÄ±r deÄŸil. Spikersiz (marka kartÄ±) devam ediliyor.`,
  ).catch(() => undefined);
  return prisma.bulletin.update({
    where: { id: bulletin.id },
    data: { status: "avatar_ready", avatarProvider: "none", avatarVideoPath: "", avatarFallbackAt: now },
  });
}

/** Ãœretim adÄ±mlarÄ±nÄ± mevcut durumdan devam ettirir; her adÄ±m DB'ye yazÄ±lÄ±r. */
async function produce(bulletinId: string, workspace: Workspace): Promise<Bulletin> {
  let bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id: bulletinId } });

  // 1) SeÃ§im + metin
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
          await sendBulletinText(workspace, `BugÃ¼n bÃ¼lten iÃ§in yeterli haber yok (${selected.found}/${count}). BÃ¼lten Ã¼retilmedi.`).catch(
            () => undefined,
          );
          return prisma.bulletin.findUniqueOrThrow({ where: { id: bulletin.id } });
        }
        draftIds = selected.drafts.map((draft) => draft.id);
        await appendLog(
          bulletin.id,
          step,
          "info",
          `${draftIds.length} haber seÃ§ildi${selected.fromPreviousDay ? ` (${selected.fromPreviousDay} tanesi Ã¶nceki gÃ¼nden)` : ""}.`,
        );
      }
      const drafts = await loadDraftsByIds(draftIds);
      const runtime = await getAiRuntime(workspace.id);
      const built = await buildBulletinScript({ workspace, drafts, runtime, date: bulletin.date });
      if (built.warning) await appendLog(bulletin.id, "metin", "warn", built.warning);
      await appendLog(bulletin.id, "metin", "info", `Metin hazÄ±r (${built.provider === "ai" ? "yapay zeka" : "yedek"}).`);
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
      const message = error instanceof Error ? error.message : "SeÃ§im/metin hatasÄ±";
      if (stageAttempts(bulletin, step) + 1 >= MAX_STAGE_ATTEMPTS) {
        await fail(bulletin.id, step, message, workspace, true);
      } else {
        await appendLog(bulletin.id, step, "error", message);
        await prisma.bulletin.update({ where: { id: bulletin.id }, data: { error: message } });
      }
      return prisma.bulletin.findUniqueOrThrow({ where: { id: bulletin.id } });
    }
  }

  // 2) Spiker planÄ± + ses (ses cinsiyeti spikerle eÅŸleÅŸir)
  if (bulletin.status === "scripted") {
    const step = "ses";
    try {
      // YedeÄŸe dÃ¼ÅŸÃ¼lmÃ¼ÅŸse plan zaten yazÄ±lmÄ±ÅŸtÄ±r (wav2lip); Kaggle yeniden denenmez.
      const forced = bulletin.avatarFallbackAt && bulletin.avatarProvider === "wav2lip";
      const plan: AnchorPlan = forced
        ? { provider: "wav2lip", gender: "male", reason: "" }
        : await planAnchor(workspace, bulletin.date, { skipKaggle: Boolean(bulletin.avatarFallbackAt) });
      if (plan.provider === "none" && (workspace.bulletinAnchorMode || "auto") !== "none") {
        await appendLog(bulletin.id, "spiker", "warn", `Spiker kullanÄ±lmayacak: ${plan.reason}`);
      } else if (plan.provider === "wav2lip") {
        await appendLog(
          bulletin.id,
          "spiker",
          "info",
          `Yedek erkek spiker (Wav2Lip) planlandÄ±; ses erkek.${plan.reason ? ` (${plan.reason})` : ""}`,
        );
      } else if (plan.provider === "kaggle") {
        await appendLog(bulletin.id, "spiker", "info", "Ana kadÄ±n spiker (Kaggle) planlandÄ±; ses kadÄ±n.");
      }
      bulletin = await prisma.bulletin.update({
        where: { id: bulletin.id },
        data: { avatarProvider: plan.provider, avatarVideoPath: "" },
      });
      const script = bulletinScriptOf(bulletin);
      const tts = await synthesizeBulletin({ bulletinId: bulletin.id, segments: scriptSegments(script), gender: plan.gender });
      for (const warning of tts.warnings) await appendLog(bulletin.id, step, "warn", warning);
      await appendLog(bulletin.id, step, "info", `Ses hazÄ±r: ${tts.provider} Â· ${tts.voice} Â· ${tts.duration.toFixed(1)} sn.`);
      const target = workspace.bulletinDurationSec || 45;
      if (tts.duration > target * 1.3) {
        await appendLog(bulletin.id, step, "warn", `Ses ${tts.duration.toFixed(0)} sn; hedef ${target} sn. Metni kÄ±saltmayÄ± dÃ¼ÅŸÃ¼n.`);
      }
      bulletin = await prisma.bulletin.update({
        where: { id: bulletin.id },
        data: {
          ttsProvider: tts.provider,
          voice: tts.voice,
          audioPath: tts.audioPath,
          wordTimings: JSON.stringify({ duration: tts.duration, words: tts.words, segments: tts.segments }),
          status: "voiced",
          error: "",
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Ses hatasÄ±";
      if (stageAttempts(bulletin, step) + 1 >= MAX_STAGE_ATTEMPTS) await fail(bulletin.id, step, message, workspace, true);
      else {
        await appendLog(bulletin.id, step, "error", message);
        await prisma.bulletin.update({ where: { id: bulletin.id }, data: { error: message } });
      }
      return prisma.bulletin.findUniqueOrThrow({ where: { id: bulletin.id } });
    }
  }

  // 3a) Ana spiker (Kaggle): iÅŸ kuyrukta bekler; video geldiyse devam, sÃ¼re dolduysa yedeÄŸe dÃ¼ÅŸ.
  if (bulletin.status === "avatar_pending" && bulletin.avatarProvider === "kaggle") {
    if (bulletin.avatarVideoPath) {
      bulletin = await prisma.bulletin.update({ where: { id: bulletin.id }, data: { status: "avatar_ready" } });
    } else if (fallbackDue(workspace, bulletin.date)) {
      bulletin = await fallbackToSecondary(bulletin, workspace, "sÃ¼re doldu");
      if (bulletin.status === "scripted") return produce(bulletin.id, workspace);
    } else {
      return bulletin; // Kaggle bekleniyor
    }
  }
  if (bulletin.status === "avatar_pending" && bulletin.avatarProvider !== "kaggle") {
    // Wav2Lip Ã§alÄ±ÅŸtÄ±rmasÄ± yarÄ±da kalmÄ±ÅŸ (sÃ¼reÃ§ yeniden baÅŸlamÄ±ÅŸ olabilir): spikersiz devam.
    await appendLog(bulletin.id, "spiker", "warn", "Spiker render'Ä± yarÄ±da kalmÄ±ÅŸtÄ±; spikersiz devam ediliyor.");
    bulletin = await prisma.bulletin.update({
      where: { id: bulletin.id },
      data: { status: "avatar_ready", avatarProvider: "none", avatarVideoPath: "" },
    });
  }
  if (bulletin.status === "voiced") {
    if (bulletin.avatarProvider === "kaggle") {
      const { publishMin } = bulletinSchedule(workspace, bulletin.date);
      const fb = fallbackMinute(workspace, bulletin.date);
      const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      bulletin = await prisma.bulletin.update({
        where: { id: bulletin.id },
        data: { status: "avatar_pending", avatarClaimedAt: null, avatarJobError: "" },
      });
      await appendLog(
        bulletin.id,
        "spiker",
        "info",
        `Ä°ÅŸ kuyruÄŸa alÄ±ndÄ±; Kaggle bekleniyor (yedeÄŸe geÃ§iÅŸ ${hhmm(fb)}, yayÄ±n ${hhmm(publishMin)}).`,
      );
      return bulletin;
    }
    if (bulletin.avatarProvider === "wav2lip") {
      bulletin = await prisma.bulletin.update({ where: { id: bulletin.id }, data: { status: "avatar_pending" } });
      await appendLog(bulletin.id, "spiker", "info", "Wav2Lip dudak senkronu baÅŸladÄ± (CPU, birkaÃ§ dakika).");
      try {
        const rendered = await renderWav2lipAnchor({
          bulletinId: bulletin.id,
          workspaceId: workspace.id,
          audioPath: bulletin.audioPath,
        });
        await appendLog(
          bulletin.id,
          "spiker",
          "info",
          `Spiker hazÄ±r: ${rendered.duration.toFixed(1)} sn, ${rendered.elapsedSec} sn sÃ¼rdÃ¼.`,
        );
        bulletin = await prisma.bulletin.update({
          where: { id: bulletin.id },
          data: { status: "avatar_ready", avatarVideoPath: rendered.path },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Wav2Lip hatasÄ±";
        await appendLog(bulletin.id, "spiker", "warn", `Spiker Ã¼retilemedi, spikersiz devam: ${message}`);
        bulletin = await prisma.bulletin.update({
          where: { id: bulletin.id },
          data: { status: "avatar_ready", avatarProvider: "none", avatarVideoPath: "" },
        });
      }
    } else {
      bulletin = await prisma.bulletin.update({ where: { id: bulletin.id }, data: { status: "avatar_ready" } });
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
        anchorVideoPath:
          (bulletin.avatarProvider === "wav2lip" || bulletin.avatarProvider === "kaggle") && bulletin.avatarVideoPath
            ? bulletin.avatarVideoPath
            : "",
        anchorName: anchorNameFor(bulletin.avatarProvider, workspace),
      });
      await appendLog(
        bulletin.id,
        step,
        "info",
        `Video hazÄ±r: ${composed.duration.toFixed(1)} sn Â· ${composed.withAnchor ? "spikerli" : "spikersiz"} Â· b-roll: ${composed.brollKinds.join(", ")}.`,
      );
      bulletin = await prisma.bulletin.update({
        where: { id: bulletin.id },
        data: {
          finalVideoPath: composed.videoPath,
          avatarProvider: composed.withAnchor ? bulletin.avatarProvider : "none",
          status: "rendered",
          error: "",
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Montaj hatasÄ±";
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
      ? `BÃ¼lten hazÄ±r, ${workspace.bulletinTime}'da otomatik yayÄ±nlanacak`
      : `BÃ¼lten onay bekliyor Â· ${workspace.bulletinTime}'da yayÄ±n`;
    const sent = await sendBulletinForApproval(workspace, bulletin, script, head).catch((error) => ({
      ok: false as const,
      messageId: "",
      error: error instanceof Error ? error.message : "Telegram hatasÄ±",
    }));
    if (!sent.ok) await appendLog(bulletin.id, "telegram", "warn", sent.error);
    else await appendLog(bulletin.id, "telegram", "info", "Onay mesajÄ± gÃ¶nderildi.");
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
    await appendLog(bulletin.id, "yayin", "error", "Video yok, yayÄ±n yapÄ±lamadÄ±.");
    return bulletin;
  }
  const script = bulletinScriptOf(bulletin);
  const identity = withIdentityDefaults(workspace);
  const caption = bulletinCaption(script, identity.brand, turkishLongDate(bulletin.date));
  await appendLog(bulletin.id, "yayin", "info", `YayÄ±n baÅŸladÄ± (${reason}).`);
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
  await appendLog(bulletin.id, "yayin", result.error ? "warn" : "info", result.error || "TÃ¼m kanallara gitti.");
  const parts = [
    `Reels: ${result.instagramPostId ? "gitti" : "gitmedi"}`,
    `Hikaye: ${result.instagramStoryId ? "gitti" : "gitmedi"}`,
    `Facebook: ${result.facebookPostId ? "gitti" : "gitmedi"}`,
    result.error,
  ].filter(Boolean);
  const text = bulletinSummaryText(
    updated,
    script,
    complete ? "BÃ¼lten yayÄ±nlandÄ±" : anyPosted ? "BÃ¼lten kÄ±smen yayÄ±nlandÄ±" : "BÃ¼lten yayÄ±nlanamadÄ±",
    workspace,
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

/** Her 5 dakikada bir cron'dan Ã§aÄŸrÄ±lÄ±r. */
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
      await appendLog(bulletin.id, "baslangic", "info", opts?.force ? "Elle baÅŸlatÄ±ldÄ±." : `HazÄ±rlÄ±k saati (${workspace.bulletinTime} - ${workspace.bulletinPrepareMinutes} dk).`);
    }

    if (PRODUCING_STATUSES.includes(bulletin.status)) {
      const result = await produce(bulletin.id, workspace);
      return { workspaceId: workspace.id, date, status: result.status, action: "uretim", error: result.error || undefined };
    }

    const timeToPublish = opts?.force || minutes >= publishMin;
    if (bulletin.status === "approved" && timeToPublish) {
      const result = await doPublish(bulletin.id, workspace, "onaylÄ±, saat geldi");
      return { workspaceId: workspace.id, date, status: result.status, action: "yayin", error: result.error || undefined };
    }

    if (bulletin.status === "awaiting_approval" && minutes >= publishMin) {
      if (workspace.bulletinAutoPublish) {
        const result = await doPublish(bulletin.id, workspace, "otomatik yayÄ±n");
        return { workspaceId: workspace.id, date, status: result.status, action: "oto-yayin", error: result.error || undefined };
      }
      if (!bulletin.reminderSentAt) {
        await sendBulletinText(
          workspace,
          `BÃ¼lten yayÄ±n saati geldi (${workspace.bulletinTime}) ama onay yok. Telegram'daki bÃ¼lten mesajÄ±ndan YayÄ±nla'ya bas veya panelden onayla.`,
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
        error: error instanceof Error ? error.message : "BÃ¼lten adÄ±mÄ± baÅŸarÄ±sÄ±z",
      });
    }
  }
  return { workspaces: workspaces.length, results };
}

export type RunMode = { background?: boolean };

/**
 * Ãœretimi iÅŸ akÄ±ÅŸÄ± kilidi altÄ±nda baÅŸlatÄ±r. background=true ise beklemez, mevcut kaydÄ± dÃ¶ner
 * (panel 8 sn'de bir yeniler); hata gÃ¼nlÃ¼ÄŸe yazÄ±lÄ±r.
 */
async function startProduction(id: string, workspace: Workspace, mode?: RunMode): Promise<Bulletin> {
  const job = withLock(workspace.id, () => produce(id, workspace));
  if (!mode?.background) return job;
  job.catch(async (error) => {
    const message = error instanceof Error ? error.message : "Ãœretim baÅŸarÄ±sÄ±z";
    await appendLog(id, "uretim", "error", message).catch(() => undefined);
    await prisma.bulletin.update({ where: { id }, data: { status: "failed", error: message } }).catch(() => undefined);
  });
  return prisma.bulletin.findUniqueOrThrow({ where: { id } });
}

function ensureNotBusy(workspaceId: string) {
  if (isWorkspaceBusy(workspaceId)) {
    throw new Error("Bu iÅŸ akÄ±ÅŸÄ±nda bÃ¼lten Ã¼retimi sÃ¼rÃ¼yor; bitmesini bekle.");
  }
}

/** DÄ±ÅŸ kaynaktan (Kaggle yÃ¼klemesi) sonra Ã¼retimi kaldÄ±ÄŸÄ± yerden arka planda sÃ¼rdÃ¼r. */
export async function resumeProduction(id: string) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  return startProduction(id, workspace, { background: true });
}

/** Panelden "YedeÄŸe geÃ§": Kaggle beklemeyi bÄ±rak, yedek spikere / spikersize geÃ§ ve Ã¼retime devam et. */
export async function fallbackNow(id: string, mode?: RunMode) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  if (!(bulletin.status === "avatar_pending" && bulletin.avatarProvider === "kaggle")) {
    throw new Error("BÃ¼lten ÅŸu an ana spikeri beklemiyor.");
  }
  ensureNotBusy(workspace.id);
  await fallbackToSecondary(bulletin, workspace, "elle yedeÄŸe geÃ§ildi");
  return startProduction(id, workspace, mode);
}

/** Panelden "Åimdi Ã¼ret": bugÃ¼nÃ¼n bÃ¼lteni yoksa oluÅŸturur, varsa sÄ±fÄ±rlayÄ±p yeniden Ã¼retir. */
export async function generateNow(workspaceId: string, date = istanbulDate(), mode?: RunMode) {
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
  const existing = await prisma.bulletin.findUnique({ where: { workspaceId_date: { workspaceId, date } } });
  if (existing) return regenerateBulletin(existing.id, { keepDrafts: false }, mode);
  ensureNotBusy(workspaceId);
  const { publishAt } = bulletinSchedule(workspace, date);
  const created = await prisma.bulletin.create({
    data: { workspaceId, date, status: "selecting", scheduledFor: publishAt },
  });
  await appendLog(created.id, "baslangic", "info", "Elle baÅŸlatÄ±ldÄ±.");
  return startProduction(created.id, workspace, mode);
}

export async function regenerateBulletin(
  id: string,
  opts?: { keepDrafts?: boolean; keepScript?: boolean },
  mode?: RunMode,
) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  if (bulletin.status === "published") throw new Error("YayÄ±nlanmÄ±ÅŸ bÃ¼lten yeniden Ã¼retilemez");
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
    keepScript ? "Ses ve video yeniden Ã¼retiliyor." : opts?.keepDrafts ? "Metin, ses ve video yeniden Ã¼retiliyor." : "Haberler yeniden seÃ§iliyor.",
  );
  if (bulletin.telegramMessageId) {
    await editBulletinMessage(workspace, bulletin.telegramMessageId, "Yeniden Ã¼retiliyorâ€¦").catch(() => undefined);
  }
  return startProduction(id, workspace, mode);
}

export async function updateBulletinScript(id: string, items: Partial<BulletinScriptItem>[], mode?: RunMode) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  if (bulletin.status === "published") throw new Error("YayÄ±nlanmÄ±ÅŸ bÃ¼lten dÃ¼zenlenemez");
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
  await appendLog(id, "metin", "info", "Metin panelden dÃ¼zenlendi.");
  return regenerateBulletin(id, { keepScript: true }, mode);
}

export async function replaceBulletinDraft(id: string, fromDraftId: string, toDraftId: string, mode?: RunMode) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  if (bulletin.status === "published") throw new Error("YayÄ±nlanmÄ±ÅŸ bÃ¼lten dÃ¼zenlenemez");
  ensureNotBusy(bulletin.workspaceId);
  const ids = parseIds(bulletin.draftIds);
  const index = ids.indexOf(fromDraftId);
  if (index < 0) throw new Error("DeÄŸiÅŸtirilecek haber bÃ¼ltende yok");
  if (ids.includes(toDraftId)) throw new Error("Bu haber zaten bÃ¼ltende");
  const [target] = await loadDraftsByIds([toDraftId]);
  if (!target) throw new Error("Yeni haber bulunamadÄ±");
  ids[index] = toDraftId;
  await prisma.bulletin.update({ where: { id }, data: { draftIds: JSON.stringify(ids) } });
  await appendLog(id, "secim", "info", `Haber deÄŸiÅŸtirildi: ${target.title.slice(0, 80)}`);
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
      throw new Error("BÃ¼lten henÃ¼z hazÄ±r deÄŸil");
    }
    if (!live.finalVideoPath) throw new Error("BÃ¼lten videosu yok");
    const { publishMin } = bulletinSchedule(workspace, live.date);
    const timePassed = nowMinutes() >= publishMin || istanbulDate() > live.date;
    if (opts?.publishNow || timePassed) {
      return doPublish(id, workspace, opts?.publishNow ? "elle yayÄ±n" : "onay, saat geÃ§miÅŸ");
    }
    const updated = await prisma.bulletin.update({ where: { id }, data: { status: "approved", error: "" } });
    await appendLog(id, "onay", "info", `OnaylandÄ±; ${workspace.bulletinTime}'da yayÄ±nlanacak.`);
    const script = bulletinScriptOf(updated);
    await editBulletinMessage(
      workspace,
      updated.telegramMessageId,
      bulletinSummaryText(updated, script, `OnaylandÄ± Â· ${workspace.bulletinTime}'da yayÄ±nlanacak`, workspace),
      emptyKeyboard(),
    ).catch(() => undefined);
    return prisma.bulletin.findUniqueOrThrow({ where: { id } });
  });
}

export async function rejectBulletin(id: string, reason = "Reddedildi") {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id } });
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: bulletin.workspaceId } });
  if (bulletin.status === "published") throw new Error("YayÄ±nlanmÄ±ÅŸ bÃ¼lten reddedilemez");
  const updated = await prisma.bulletin.update({ where: { id }, data: { status: "rejected", error: reason } });
  await appendLog(id, "onay", "info", reason);
  await editBulletinMessage(
    workspace,
    updated.telegramMessageId,
    bulletinSummaryText(updated, bulletinScriptOf(updated), "Reddedildi", workspace),
    emptyKeyboard(),
  ).catch(() => undefined);
  return prisma.bulletin.findUniqueOrThrow({ where: { id } });
}

/** Telegram inline buton iÅŸleyicisi (bo / bn / br). lib/telegram.ts dinamik import ile Ã§aÄŸÄ±rÄ±r. */
export async function handleBulletinTelegramAction(
  workspace: Workspace,
  action: string,
  bulletinId: string,
  query: { id: string; message?: { message_id?: number } },
) {
  const token = workspace.telegramBotToken;
  const bulletin = await prisma.bulletin.findUnique({ where: { id: bulletinId } });
  if (!bulletin || bulletin.workspaceId !== workspace.id) {
    await answerCallback(token, query.id, "BÃ¼lten bulunamadÄ±", true);
    return;
  }
  if (action === "bn") {
    if (bulletin.status === "published") {
      await answerCallback(token, query.id, "BÃ¼lten zaten yayÄ±nlandÄ±", true);
      return;
    }
    await answerCallback(token, query.id, "Reddedildi");
    await rejectBulletin(bulletin.id, "Telegram'dan reddedildi");
    return;
  }
  if (action === "br") {
    if (bulletin.status === "published") {
      await answerCallback(token, query.id, "YayÄ±nlanmÄ±ÅŸ bÃ¼lten yeniden Ã¼retilemez", true);
      return;
    }
    await answerCallback(token, query.id, "Yeniden Ã¼retiliyorâ€¦");
    try {
      await regenerateBulletin(bulletin.id, { keepDrafts: true });
    } catch (error) {
      await sendBulletinText(workspace, `Yeniden Ã¼retim baÅŸarÄ±sÄ±z: ${error instanceof Error ? error.message : "hata"}`).catch(() => undefined);
    }
    return;
  }
  if (action === "bo") {
    if (!["awaiting_approval", "approved", "published"].includes(bulletin.status) || !bulletin.finalVideoPath) {
      await answerCallback(token, query.id, "BÃ¼lten henÃ¼z hazÄ±r deÄŸil", true);
      return;
    }
    const { publishMin } = bulletinSchedule(workspace, bulletin.date);
    const now = nowMinutes() >= publishMin || istanbulDate() > bulletin.date;
    await answerCallback(token, query.id, now ? "YayÄ±nlanÄ±yorâ€¦" : `OnaylandÄ±, ${workspace.bulletinTime}'da gider`);
    try {
      await approveBulletin(bulletin.id, { publishNow: bulletin.status === "published" });
    } catch (error) {
      await sendBulletinText(workspace, `YayÄ±n baÅŸarÄ±sÄ±z: ${error instanceof Error ? error.message : "hata"}`).catch(() => undefined);
    }
  }
}

/** /bulten komutu: bugÃ¼nÃ¼n bÃ¼ltenini yeniden gÃ¶nderir. */
export async function resendTodayBulletin(workspace: Workspace) {
  const date = istanbulDate();
  const bulletin = await prisma.bulletin.findUnique({ where: { workspaceId_date: { workspaceId: workspace.id, date } } });
  if (!bulletin) {
    await sendBulletinText(workspace, "BugÃ¼n iÃ§in bÃ¼lten yok. HazÄ±rlÄ±k saatinde otomatik baÅŸlar; panelden Åimdi Ã¼ret de diyebilirsin.");
    return;
  }
  if (!bulletin.finalVideoPath) {
    await sendBulletinText(workspace, `BÃ¼lten durumu: ${bulletin.status}${bulletin.error ? `\n${bulletin.error}` : ""}`);
    return;
  }
  const sent = await sendBulletinForApproval(workspace, bulletin, bulletinScriptOf(bulletin), `Durum: ${bulletin.status}`);
  if (sent.ok && sent.messageId) {
    await prisma.bulletin.update({ where: { id: bulletin.id }, data: { telegramMessageId: sent.messageId } });
  }
}
