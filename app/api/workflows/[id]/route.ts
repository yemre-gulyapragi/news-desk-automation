import { NextResponse } from "next/server";
import { newJobToken } from "@/lib/bulletin/avatar/kaggle";
import { isGeminiVoice } from "@/lib/bulletin/gemini-tts";
import { prisma } from "@/lib/db";
import { withIdentityDefaults } from "@/lib/prompt";
import { probeSiteEndpoint } from "@/lib/site-publish";
import { checkChannelAccess, normalizeChannelId, setupTelegramWebhook, sendTelegramText, telegramGetMe } from "@/lib/telegram";
import { getWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

type BulletinFields = {
  bulletinEnabled: boolean;
  bulletinTime: string;
  bulletinPrepareMinutes: number;
  bulletinFallbackMinutes: number;
  bulletinAutoPublish: boolean;
  bulletinNewsCount: number;
  bulletinDurationSec: number;
  bulletinAnchorMode: string;
  anchorPrimaryName: string;
  anchorSecondaryName: string;
  kaggleJobToken: string;
  anchorEngine: string;
  didApiKey: string;
  ttsProvider: string;
  geminiVoiceFemale: string;
  geminiVoiceMale: string;
  apifyToken: string;
};

function bulletinFields(workspace: BulletinFields) {
  return {
    apifyToken: workspace.apifyToken ? "••••••••" : "",
    hasApifyToken: Boolean(workspace.apifyToken),
    ttsProvider: workspace.ttsProvider === "edge" ? "edge" : "gemini",
    geminiVoiceFemale: workspace.geminiVoiceFemale,
    geminiVoiceMale: workspace.geminiVoiceMale,
    bulletinEnabled: workspace.bulletinEnabled,
    bulletinTime: workspace.bulletinTime,
    bulletinPrepareMinutes: workspace.bulletinPrepareMinutes,
    bulletinFallbackMinutes: workspace.bulletinFallbackMinutes,
    bulletinAutoPublish: workspace.bulletinAutoPublish,
    bulletinNewsCount: workspace.bulletinNewsCount,
    bulletinDurationSec: workspace.bulletinDurationSec,
    bulletinAnchorMode: workspace.bulletinAnchorMode === "none" ? "none" : "auto",
    anchorPrimaryName: workspace.anchorPrimaryName,
    anchorSecondaryName: workspace.anchorSecondaryName,
    kaggleJobToken: workspace.kaggleJobToken ? "••••••••" : "",
    hasKaggleJobToken: Boolean(workspace.kaggleJobToken),
    anchorEngine: workspace.anchorEngine === "did" ? "did" : "kaggle",
    didApiKey: workspace.didApiKey ? "••••••••" : "",
    hasDidApiKey: Boolean(workspace.didApiKey),
  };
}

function clampInt(value: unknown, fallback: number, min: number, max: number) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function timeOrDefault(value: unknown, fallback: string) {
  const text = String(value ?? "").trim();
  return /^\d{1,2}:\d{2}$/.test(text) ? text.padStart(5, "0") : fallback;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const workspace = await getWorkspace(id);
  if (!workspace) {
    return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  }
  const identity = withIdentityDefaults(workspace);
  let telegramUsername = "";
  if (workspace.telegramBotToken) {
    const me = await telegramGetMe(workspace.telegramBotToken);
    if (me.ok) telegramUsername = me.username;
  }
  return NextResponse.json({
    id: identity.id,
    name: identity.name,
    brand: identity.brand,
    tone: identity.tone,
    audience: identity.audience,
    contentFocus: identity.contentFocus,
    bannedTopics: identity.bannedTopics,
    siteUrl: workspace.siteUrl,
    siteToken: workspace.siteToken ? "••••••••" : "",
    hasSiteToken: Boolean(workspace.siteToken),
    telegramBotToken: workspace.telegramBotToken ? "••••••••" : "",
    telegramChatId: workspace.telegramChatId,
    telegramChannelId: workspace.telegramChannelId,
    telegramUsername,
    hasTelegram: Boolean(workspace.telegramBotToken && workspace.telegramChatId),
    topics: workspace.topics,
    qualityThreshold: workspace.qualityThreshold,
    publishHours: workspace.publishHours,
    lastIngestAt: workspace.lastIngestAt,
    lastIngestSummary: workspace.lastIngestSummary,
    ...bulletinFields(workspace),
  });
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const workspace = await getWorkspace(id);
  if (!workspace) {
    return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  }
  const body = await request.json();
  const name = String(body.name ?? workspace.name).trim() || workspace.name;
  const siteUrl = String(body.siteUrl ?? workspace.siteUrl).trim();
  const updated = await prisma.workspace.update({
    where: { id },
    data: {
      name,
      brand: String(body.brand ?? workspace.brand),
      tone: String(body.tone ?? workspace.tone),
      audience: String(body.audience ?? workspace.audience),
      contentFocus: String(body.contentFocus ?? workspace.contentFocus),
      bannedTopics: String(body.bannedTopics ?? workspace.bannedTopics),
      siteUrl,
      siteToken:
        body.siteToken && body.siteToken !== "••••••••" ? String(body.siteToken) : workspace.siteToken,
      telegramBotToken:
        body.telegramBotToken && body.telegramBotToken !== "••••••••"
          ? String(body.telegramBotToken)
          : workspace.telegramBotToken,
      telegramChatId: String(body.telegramChatId ?? workspace.telegramChatId),
      telegramChannelId: normalizeChannelId(String(body.telegramChannelId ?? workspace.telegramChannelId)),
      topics: String(body.topics ?? workspace.topics),
      qualityThreshold: String(body.qualityThreshold ?? workspace.qualityThreshold),
      publishHours: String(body.publishHours ?? workspace.publishHours),
      bulletinEnabled:
        typeof body.bulletinEnabled === "boolean" ? body.bulletinEnabled : workspace.bulletinEnabled,
      bulletinTime: timeOrDefault(body.bulletinTime, workspace.bulletinTime),
      bulletinPrepareMinutes: clampInt(body.bulletinPrepareMinutes, workspace.bulletinPrepareMinutes, 10, 600),
      bulletinFallbackMinutes: clampInt(body.bulletinFallbackMinutes, workspace.bulletinFallbackMinutes, 5, 300),
      bulletinAutoPublish:
        typeof body.bulletinAutoPublish === "boolean" ? body.bulletinAutoPublish : workspace.bulletinAutoPublish,
      bulletinNewsCount: clampInt(body.bulletinNewsCount, workspace.bulletinNewsCount, 3, 8),
      bulletinDurationSec: clampInt(body.bulletinDurationSec, workspace.bulletinDurationSec, 30, 90),
      bulletinAnchorMode: ["auto", "none"].includes(String(body.bulletinAnchorMode))
        ? String(body.bulletinAnchorMode)
        : workspace.bulletinAnchorMode,
      anchorEngine: ["kaggle", "did"].includes(String(body.anchorEngine)) ? String(body.anchorEngine) : workspace.anchorEngine,
      ttsProvider: ["gemini", "edge"].includes(String(body.ttsProvider)) ? String(body.ttsProvider) : workspace.ttsProvider,
      apifyToken:
        body.apifyToken === "sil"
          ? ""
          : body.apifyToken && body.apifyToken !== "••••••••"
            ? String(body.apifyToken).trim()
            : workspace.apifyToken,
      geminiVoiceFemale: isGeminiVoice(String(body.geminiVoiceFemale || "")) ? String(body.geminiVoiceFemale) : workspace.geminiVoiceFemale,
      geminiVoiceMale: isGeminiVoice(String(body.geminiVoiceMale || "")) ? String(body.geminiVoiceMale) : workspace.geminiVoiceMale,
      didApiKey:
        body.didApiKey === "sil"
          ? ""
          : body.didApiKey && body.didApiKey !== "••••••••"
            ? String(body.didApiKey).trim()
            : workspace.didApiKey,
      anchorPrimaryName: String(body.anchorPrimaryName ?? workspace.anchorPrimaryName),
      anchorSecondaryName: String(body.anchorSecondaryName ?? workspace.anchorSecondaryName),
      kaggleJobToken:
        body.kaggleJobToken === "yeni"
          ? newJobToken()
          : body.kaggleJobToken === "sil"
            ? ""
            : body.kaggleJobToken && body.kaggleJobToken !== "••••••••"
              ? String(body.kaggleJobToken)
              : workspace.kaggleJobToken,
    },
  });
  // Yeni üretilen anahtar yalnızca bu yanıtta düz metin döner.
  const kaggleJobTokenPlain = body.kaggleJobToken === "yeni" ? updated.kaggleJobToken : "";
  let siteError = "";
  if (updated.siteUrl.trim()) {
    const probe = await probeSiteEndpoint(updated.siteUrl);
    if (!probe.ok) siteError = probe.error;
  }
  let telegramError = "";
  let telegramUsername = "";
  if (updated.telegramBotToken) {
    const hook = await setupTelegramWebhook(updated.id, updated.telegramBotToken);
    if (!hook.ok) telegramError = hook.error;
    else {
      telegramUsername = hook.username;
      if (updated.telegramChannelId && updated.telegramChannelId !== workspace.telegramChannelId) {
        const channel = await checkChannelAccess(updated.telegramBotToken, updated.telegramChannelId);
        if (!channel.ok) telegramError = channel.error;
      }
      if (updated.telegramChatId) {
        await sendTelegramText(
          updated.telegramBotToken,
          updated.telegramChatId,
          "Onay bildirimleri açık. Yeni haber taslakları bu sohbete düşer. /bekleyen yazınca kuyruk yeniden gelir.",
        ).catch(() => undefined);
      }
    }
  }
  return NextResponse.json({
    id: updated.id,
    name: updated.name,
    brand: updated.brand,
    tone: updated.tone,
    audience: updated.audience,
    contentFocus: updated.contentFocus,
    bannedTopics: updated.bannedTopics,
    siteUrl: updated.siteUrl,
    siteToken: updated.siteToken ? "••••••••" : "",
    hasSiteToken: Boolean(updated.siteToken),
    telegramBotToken: updated.telegramBotToken ? "••••••••" : "",
    telegramChatId: updated.telegramChatId,
    telegramChannelId: updated.telegramChannelId,
    telegramUsername,
    hasTelegram: Boolean(updated.telegramBotToken && updated.telegramChatId),
    topics: updated.topics,
    qualityThreshold: updated.qualityThreshold,
    publishHours: updated.publishHours,
    lastIngestAt: updated.lastIngestAt,
    lastIngestSummary: updated.lastIngestSummary,
    ...bulletinFields(updated),
    kaggleJobTokenPlain,
    telegramError,
    siteError,
  });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const workspace = await getWorkspace(id);
  if (!workspace) {
    return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  }
  await prisma.workspace.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
