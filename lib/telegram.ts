import { createHash, timingSafeEqual } from "node:crypto";
import type { Draft, DraftAsset, Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ensureSourcePhoto } from "@/lib/images";
import { ensureFramedDraftMedia } from "@/lib/social-publish";
import { isSocialQueued, publishDraftById, recoverStalePublishing, socialPublishIncomplete } from "@/lib/publish";
import { isVideoAsset, readVideoFile } from "@/lib/video";

const publishLocks = new Map<string, Promise<void>>();

async function withWorkspaceLock(workspaceId: string, fn: () => Promise<void>) {
  const previous = publishLocks.get(workspaceId) ?? Promise.resolve();
  let release: () => void = () => {};
  const current = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  publishLocks.set(
    workspaceId,
    previous.then(
      () => current,
      () => current,
    ),
  );
  await previous.catch(() => undefined);
  try {
    await fn();
  } finally {
    release();
  }
}

function publicOrigin() {
  return (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");
}

export function telegramWebhookSecret(botToken: string) {
  return createHash("sha256").update(`tg:${botToken}`).digest("hex");
}

export function telegramSecretOk(botToken: string, header: string | null) {
  if (!header) return false;
  const expected = telegramWebhookSecret(botToken);
  const left = Buffer.from(header);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function apiUrl(token: string, method: string) {
  return `https://api.telegram.org/bot${token}/${method}`;
}

type TelegramResult = {
  ok?: boolean;
  description?: string;
  result?: {
    message_id?: number;
    username?: string;
    first_name?: string;
    url?: string;
    last_error_message?: string;
  };
};

export async function telegramCall(token: string, method: string, body?: BodyInit, json = true) {
  const response = await fetch(apiUrl(token, method), {
    method: body ? "POST" : "GET",
    headers: json && body ? { "Content-Type": "application/json" } : undefined,
    body,
  });
  return (await response.json().catch(() => ({}))) as TelegramResult;
}

export async function telegramGetMe(botToken: string) {
  const data = await telegramCall(botToken, "getMe");
  if (!data.ok) {
    return { ok: false as const, error: data.description || "Token geçersiz. BotFather’dan yeni token al." };
  }
  return {
    ok: true as const,
    username: data.result?.username || "",
    name: data.result?.first_name || "",
  };
}

const TG_CHANNELS = [
  { id: "site", label: "Site", code: "s" },
  { id: "instagram", label: "Instagram", code: "i" },
  { id: "facebook", label: "Facebook", code: "f" },
  { id: "x", label: "X", code: "x" },
] as const;

function parseChannels(raw: string) {
  const list = String(raw || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return list.length ? list : ["site", "instagram", "facebook", "x"];
}

function approvalKeyboard(draftId: string, channelsRaw = "site,instagram,facebook,x", retry = false) {
  const selected = new Set(parseChannels(channelsRaw));
  const toggles = TG_CHANNELS.map((channel) => ({
    text: `${selected.has(channel.id) ? "✅" : "☐"} ${channel.label}`,
    callback_data: `ch:${draftId}:${channel.code}`,
  }));
  return {
    inline_keyboard: [
      toggles.slice(0, 2),
      toggles.slice(2, 4),
      [
        { text: retry ? "🔁 Seçilenleri yayınla" : "✅ Onayla ve yayınla", callback_data: `ok:${draftId}` },
        { text: "❌ Reddet", callback_data: `no:${draftId}` },
      ],
      [
        { text: "Hikaye", callback_data: `hy:${draftId}` },
        { text: "🎙 Bültene ekle", callback_data: `bp:${draftId}` },
      ],
    ],
  };
}

function noKeyboard() {
  return { inline_keyboard: [] as { text: string; callback_data: string }[][] };
}

function draftCaption(draft: { title: string; summary: string; sourceName: string; status?: string }) {
  const summary = draft.summary.trim().slice(0, 700);
  const head = draft.status === "ready" ? "Sosyal paylaşım eksik" : "Onay bekliyor";
  const text = `${head}\n\n${draft.title.trim()}\n\n${summary}\n\nKaynak: ${draft.sourceName}`;
  return text.slice(0, 1024);
}

export async function setupTelegramWebhook(workspaceId: string, botToken: string) {
  const me = await telegramGetMe(botToken);
  if (!me.ok) return me;
  const origin = publicOrigin();
  if (!origin || /localhost|127\.0\.0\.1/i.test(origin)) {
    return { ok: false as const, error: "Telegram için NEXT_PUBLIC_APP_URL genel HTTPS olsun." };
  }
  const data = await telegramCall(
    botToken,
    "setWebhook",
    JSON.stringify({
      url: `${origin}/api/telegram/webhook/${workspaceId}`,
      secret_token: telegramWebhookSecret(botToken),
      allowed_updates: ["message", "callback_query"],
      drop_pending_updates: false,
    }),
  );
  if (!data.ok) {
    return { ok: false as const, error: data.description || "Webhook kurulamadı", username: me.username };
  }
  return { ok: true as const, username: me.username, name: me.name };
}

export async function sendTelegramText(token: string, chatId: string, text: string) {
  return telegramCall(token, "sendMessage", JSON.stringify({ chat_id: chatId, text }));
}

async function sendDraftMessage(
  token: string,
  chatId: string,
  draft: Draft & { assets: DraftAsset[] },
) {
  const withSource = (await ensureSourcePhoto(draft.id)) || draft;
  const retry = withSource.status === "ready" || withSource.status === "edited";
  const caption = draftCaption({
    ...withSource,
    status: socialPublishIncomplete(withSource) && withSource.status === "ready" ? "ready" : withSource.status,
  });
  const keyboard = approvalKeyboard(withSource.id, withSource.channels, retry && socialPublishIncomplete(withSource));
  const framed = await ensureFramedDraftMedia(withSource, { stillVideo: false }).catch(() => null);
  const video = withSource.assets.find((item) => isVideoAsset(item) && !/Ornek hikaye/i.test(item.reason));
  if (video) {
    const file = await readVideoFile(video.path).catch(() => null);
    if (file?.length && file.length < 49 * 1024 * 1024) {
      const form = new FormData();
      form.append("chat_id", chatId);
      form.append("caption", caption);
      form.append("reply_markup", JSON.stringify(keyboard));
      form.append("supports_streaming", "true");
      form.append("video", new Blob([new Uint8Array(file)], { type: "video/mp4" }), "haber.mp4");
      const uploaded = await telegramCall(token, "sendVideo", form, false);
      if (uploaded.ok) {
        if (framed?.storyJpeg) {
          const storyForm = new FormData();
          storyForm.append("chat_id", chatId);
          storyForm.append("caption", "Hikaye kartı — foto pencerede, başlık kırmızı bantta");
          storyForm.append("photo", new Blob([new Uint8Array(framed.storyJpeg)], { type: "image/jpeg" }), "hikaye.jpg");
          await telegramCall(token, "sendPhoto", storyForm, false);
        }
        return uploaded;
      }
    }
  }
  const jpeg = framed?.feedJpeg || framed?.sourceJpeg;
  if (jpeg) {
    const form = new FormData();
    form.append("chat_id", chatId);
    form.append("caption", caption);
    form.append("reply_markup", JSON.stringify(keyboard));
    form.append("photo", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "haber.jpg");
    const uploaded = await telegramCall(token, "sendPhoto", form, false);
    if (uploaded.ok) {
      if (framed?.storyJpeg) {
        const storyForm = new FormData();
        storyForm.append("chat_id", chatId);
        storyForm.append("caption", "Hikaye kartı — foto pencerede, başlık kırmızı bantta");
        storyForm.append("photo", new Blob([new Uint8Array(framed.storyJpeg)], { type: "image/jpeg" }), "hikaye.jpg");
        await telegramCall(token, "sendPhoto", storyForm, false);
      }
      return uploaded;
    }
  }
  return telegramCall(
    token,
    "sendMessage",
    JSON.stringify({
      chat_id: chatId,
      text: caption,
      reply_markup: keyboard,
    }),
  );
}

async function flushPendingDrafts(token: string, chatId: string, workspaceId: string) {
  await recoverStalePublishing();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [queue, ready] = await Promise.all([
    prisma.draft.findMany({
      where: { workspaceId, status: { in: ["pending", "edited"] } },
      include: { assets: { orderBy: { createdAt: "desc" } } },
      orderBy: { createdAt: "desc" },
      take: 8,
    }),
    prisma.draft.findMany({
      where: { workspaceId, status: "ready", updatedAt: { gte: since } },
      include: { assets: { orderBy: { createdAt: "desc" } } },
      orderBy: { updatedAt: "desc" },
      take: 12,
    }),
  ]);
  const incompleteReady = ready.filter(socialPublishIncomplete);
  const unique = [...incompleteReady, ...queue]
    .filter((draft, index, all) => all.findIndex((item) => item.id === draft.id) === index)
    .slice(0, 8);
  for (const draft of unique) {
    await sendDraftMessage(token, chatId, draft);
  }
  return unique.length;
}

export async function notifyDraftForApproval(draftId: string) {
  const draft = await prisma.draft.findUnique({
    where: { id: draftId },
    include: { workspace: true, assets: { orderBy: { createdAt: "desc" } } },
  });
  if (!draft) return;
  const { telegramBotToken: token, telegramChatId: chatId } = draft.workspace;
  if (!token.trim() || !chatId.trim()) return;
  if (!["pending", "edited"].includes(draft.status)) return;
  await sendDraftMessage(token, chatId, draft);
}

/** Kanal kimliği: @kanaladi, t.me/kanaladi veya -100... sayısal kimlik. */
export function normalizeChannelId(raw: string) {
  const value = raw.trim().replace(/^https?:\/\/t\.me\//i, "").replace(/\/$/, "");
  if (!value) return "";
  if (/^-?\d+$/.test(value)) return value;
  return value.startsWith("@") ? value : `@${value}`;
}

/**
 * Yayınlanan haberi herkese açık Telegram kanalına gönderir (bir kez): çerçeveli görsel, vurucu başlık, kısa özet, link.
 * Bot kanala yönetici olarak eklenmiş olmalı.
 */
export async function postDraftToChannel(draftId: string) {
  const draft = await prisma.draft.findUnique({
    where: { id: draftId },
    include: { workspace: true, assets: { orderBy: { createdAt: "desc" } } },
  });
  if (!draft || draft.telegramChannelPostedAt || !draft.siteSlug) return;
  const token = draft.workspace.telegramBotToken.trim();
  const channel = normalizeChannelId(draft.workspace.telegramChannelId);
  if (!token || !channel) return;
  // Aynı haber iki kez gitmesin: önce işaretle, başarısızsa geri al.
  const claimed = await prisma.draft.updateMany({
    where: { id: draftId, telegramChannelPostedAt: null },
    data: { telegramChannelPostedAt: new Date() },
  });
  if (!claimed.count) return;
  const site = (draft.workspace.siteUrl || "").replace(/\/$/, "");
  const link = site ? `${site}/haber/${draft.siteSlug}` : "";
  const head = draft.hook.trim() || draft.title.trim();
  const caption = [head, draft.summary.trim().slice(0, 600), link ? `👉 ${link}` : ""].filter(Boolean).join("\n\n").slice(0, 1024);
  const framed = await ensureFramedDraftMedia(draft, { stillVideo: false }).catch(() => null);
  const jpeg = framed?.feedJpeg || framed?.sourceJpeg;
  let sent: TelegramResult;
  if (jpeg) {
    const form = new FormData();
    form.append("chat_id", channel);
    form.append("caption", caption);
    form.append("photo", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "haber.jpg");
    sent = await telegramCall(token, "sendPhoto", form, false);
  } else {
    sent = await telegramCall(token, "sendMessage", JSON.stringify({ chat_id: channel, text: caption }));
  }
  if (!sent.ok) {
    await prisma.draft.update({ where: { id: draftId }, data: { telegramChannelPostedAt: null } });
    console.error("Telegram kanal:", sent.description);
  }
}

/** Kanal ayarı kaydedilirken: bot kanala yazabiliyor mu? */
export async function checkChannelAccess(token: string, raw: string) {
  const channel = normalizeChannelId(raw);
  if (!channel) return { ok: true as const, channel: "" };
  const chat = await telegramCall(token, "getChat", JSON.stringify({ chat_id: channel }));
  if (!chat.ok) return { ok: false as const, channel, error: `Kanal bulunamadı (${chat.description || "?"}). Botu kanala yönetici olarak ekle.` };
  return { ok: true as const, channel };
}

/**
 * Site panelinden elle girilen haber paylaşıldıktan sonra: Instagram / Facebook sonucu ve X için elle
 * paylaşılacak paket (çerçeveli görsel, başlık, link, tam metin).
 */
export async function sendSiteShareReport(draftId: string, xLink: string) {
  const draft = await prisma.draft.findUnique({
    where: { id: draftId },
    include: { workspace: true, assets: { orderBy: { createdAt: "desc" } } },
  });
  if (!draft) return;
  const { telegramBotToken: token, telegramChatId: chatId } = draft.workspace;
  if (!token.trim() || !chatId.trim()) return;

  const summary = publishSummary({ ...draft, channels: draft.channels });
  await sendTelegramText(token, chatId, summary.text.replace(/\nX: gitmedi/, ""));

  const framed = await ensureFramedDraftMedia(draft, { stillVideo: false }).catch(() => null);
  const jpeg = framed?.feedJpeg || framed?.sourceJpeg;
  const caption = `X için (elle paylaş)\n\n${draft.title}\n\n${xLink}`.slice(0, 1024);
  if (jpeg) {
    const form = new FormData();
    form.append("chat_id", chatId);
    form.append("caption", caption);
    form.append("photo", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "x-gorsel.jpg");
    const sent = await telegramCall(token, "sendPhoto", form, false);
    if (!sent.ok) await sendTelegramText(token, chatId, caption);
  } else {
    await sendTelegramText(token, chatId, caption);
  }
  const fullText = `${draft.title}\n\n${draft.body.trim()}`;
  for (let offset = 0; offset < fullText.length && offset < 12000; offset += 3900) {
    await sendTelegramText(token, chatId, fullText.slice(offset, offset + 3900));
  }
}

async function editTelegram(
  token: string,
  chatId: string,
  messageId: number,
  text: string,
  hasMedia: boolean,
  keyboard?: ReturnType<typeof approvalKeyboard> | ReturnType<typeof noKeyboard>,
) {
  const method = hasMedia ? "editMessageCaption" : "editMessageText";
  const payload: Record<string, unknown> = hasMedia
    ? { chat_id: chatId, message_id: messageId, caption: text }
    : { chat_id: chatId, message_id: messageId, text };
  if (keyboard) payload.reply_markup = keyboard;
  await telegramCall(token, method, JSON.stringify(payload));
}

function publishSummary(published: {
  title: string;
  status: string;
  siteSlug: string;
  siteError: string;
  facebookPostId: string;
  instagramPostId: string;
  instagramStoryId?: string;
  xPostId?: string;
  socialError: string;
  socialQueuedAt?: Date | string | null;
  channels?: string | null;
}) {
  const queued = isSocialQueued(published) && !published.socialError;
  const incomplete = published.status !== "ready" || (!queued && socialPublishIncomplete(published));
  const parts = [
    published.siteSlug ? `Site: /haber/${published.siteSlug}` : published.siteError ? `Site: ${published.siteError}` : "",
    published.facebookPostId ? "Facebook: gitti" : queued ? "Facebook: sırada (yoğun saatte 20, diğerinde 40 dk arayla)" : "Facebook: gitmedi",
    published.instagramPostId ? "Instagram: gitti" : queued ? "Instagram: sırada (yoğun saatte 20, diğerinde 40 dk arayla)" : "Instagram: gitmedi",
    published.instagramStoryId
      ? "Hikaye: gitti"
      : queued
        ? "Hikaye: sırada"
        : "Hikaye: gitmedi",
    published.xPostId ? "X: gitti" : queued ? "X: sırada (yoğun saatte 20, diğerinde 40 dk arayla)" : "X: gitmedi",
    published.socialError || "",
  ].filter(Boolean);
  const text = incomplete
    ? `Yayın eksik\n\n${published.title}\n\n${parts.join("\n") || "Hata"}`
    : queued
      ? `Site gitti, sosyal sırada\n\n${published.title}\n\n${parts.join("\n")}`
      : `Yayınlandı\n\n${published.title}\n\n${parts.join("\n")}`;
  return { incomplete, text: text.slice(0, 1024) };
}

export async function handleTelegramUpdate(
  workspace: Workspace,
  update: {
    message?: { chat?: { id?: number }; text?: string };
    callback_query?: {
      id: string;
      data?: string;
      message?: { message_id?: number; chat?: { id?: number }; photo?: unknown[]; video?: unknown };
    };
  },
) {
  const token = workspace.telegramBotToken;
  if (!token) return;

  const startText = update.message?.text?.trim() || "";
  if ((startText === "/start" || startText.startsWith("/start ")) && update.message?.chat?.id != null) {
    const chatId = String(update.message.chat.id);
    const bound = workspace.telegramChatId.trim();
    if (bound && bound !== chatId) {
      await sendTelegramText(
        token,
        chatId,
        "Bu bot başka bir sohbete bağlı. Panelde chat id’yi sil, sonra buradan /start yaz.",
      );
      return;
    }
    const firstBind = !bound;
    await prisma.workspace.update({
      where: { id: workspace.id },
      data: { telegramChatId: chatId },
    });
    await sendTelegramText(
      token,
      chatId,
      firstBind
        ? "Bildirim açık. Onayla deyince site hemen gider; Facebook/Instagram 30 dakikada bir sırayla paylaşılır. Bekleyen taslaklar şimdi gelir."
        : "Bu sohbet bağlı. Bekleyen taslaklar yeniden gönderiliyor.",
    );
    await flushPendingDrafts(token, chatId, workspace.id);
    return;
  }

  if ((startText === "/bekleyen" || startText.startsWith("/bekleyen ")) && update.message?.chat?.id != null) {
    const chatId = String(update.message.chat.id);
    if (workspace.telegramChatId && chatId !== workspace.telegramChatId) {
      await sendTelegramText(token, chatId, "Bu sohbet yetkili değil.");
      return;
    }
    if (!workspace.telegramChatId.trim()) {
      await prisma.workspace.update({
        where: { id: workspace.id },
        data: { telegramChatId: chatId },
      });
    }
    const pending = await flushPendingDrafts(token, chatId, workspace.id);
    await sendTelegramText(
      token,
      chatId,
      pending ? `${pending} bekleyen taslak gönderildi.` : "Bekleyen taslak yok.",
    );
    return;
  }

  if ((startText === "/bulten" || startText.startsWith("/bulten ")) && update.message?.chat?.id != null) {
    const chatId = String(update.message.chat.id);
    if (workspace.telegramChatId && chatId !== workspace.telegramChatId) {
      await sendTelegramText(token, chatId, "Bu sohbet yetkili değil.");
      return;
    }
    const { resendTodayBulletin } = await import("@/lib/bulletin/pipeline");
    await resendTodayBulletin(workspace);
    return;
  }

  // Link atılırsa haber yapılır: "övgü <link>" / "eleştiri <link>" / "yorum <link>" yorumlu haber, düz link haber.
  const linkMatch = startText.match(/https?:\/\/\S+/i);
  if (linkMatch && update.message?.chat?.id != null) {
    const chatId = String(update.message.chat.id);
    if (!workspace.telegramChatId || chatId !== workspace.telegramChatId) {
      await sendTelegramText(token, chatId, "Bu sohbet yetkili değil.");
      return;
    }
    const lower = startText.toLocaleLowerCase("tr-TR");
    const stance = /övgü|ovgu|övücü|olumlu/.test(lower)
      ? "ovucu"
      : /eleştir|elestir|olumsuz/.test(lower)
        ? "elestirel"
        : /yorum|dengeli/.test(lower)
          ? "dengeli"
          : "";
    const url = linkMatch[0].replace(/[)\].,]+$/, "");
    await sendTelegramText(token, chatId, stance ? `Yorumlu haber hazırlanıyor (${stance === "ovucu" ? "övücü" : stance === "elestirel" ? "eleştirel" : "dengeli"})…` : "Haber hazırlanıyor…");
    try {
      const { ingestSingleUrl } = await import("@/lib/ingest");
      await ingestSingleUrl(workspace.id, url, stance ? { mode: "yorum", stance } : { mode: "haber" });
    } catch (error) {
      await sendTelegramText(token, chatId, `Haber yapılamadı: ${error instanceof Error ? error.message : "bilinmeyen hata"}`);
    }
    return;
  }

  const query = update.callback_query;
  if (!query?.id || !query.data || query.message?.chat?.id == null) return;

  const chatId = String(query.message.chat.id);
  if (workspace.telegramChatId && chatId !== workspace.telegramChatId) {
    await telegramCall(token, "answerCallbackQuery", JSON.stringify({ callback_query_id: query.id, text: "Bu sohbet yetkili değil", show_alert: true }));
    return;
  }

  const [action, draftId, channelCode] = query.data.split(":");
  if (draftId && action === "bp") {
    // Haberi sıradaki akşam bültenine ekle / çıkar (onay durumundan bağımsız).
    try {
      const { toggleBulletinPin } = await import("@/lib/bulletin/pin");
      const { turkishLongDate } = await import("@/lib/bulletin/time");
      const result = await toggleBulletinPin(draftId, workspace);
      await telegramCall(token, "answerCallbackQuery", JSON.stringify({
        callback_query_id: query.id,
        text: result.pinned ? `${turkishLongDate(result.date)} bültenine eklendi` : "Bültenden çıkarıldı",
        show_alert: false,
      }));
    } catch (error) {
      await telegramCall(token, "answerCallbackQuery", JSON.stringify({
        callback_query_id: query.id,
        text: error instanceof Error ? error.message : "Eklenemedi",
        show_alert: true,
      }));
    }
    return;
  }
  if (draftId && (action === "bo" || action === "bn" || action === "br")) {
    const { handleBulletinTelegramAction } = await import("@/lib/bulletin/pipeline");
    await handleBulletinTelegramAction(workspace, action, draftId, query);
    return;
  }
  if (!draftId || (action !== "ok" && action !== "no" && action !== "ch" && action !== "hy")) {
    await telegramCall(token, "answerCallbackQuery", JSON.stringify({ callback_query_id: query.id, text: "Geçersiz" }));
    return;
  }

  const draft = await prisma.draft.findUnique({ where: { id: draftId } });
  if (!draft || draft.workspaceId !== workspace.id) {
    await telegramCall(token, "answerCallbackQuery", JSON.stringify({ callback_query_id: query.id, text: "Taslak yok", show_alert: true }));
    return;
  }

  const hasMedia = Boolean(query.message.photo?.length || query.message.video);
  const messageId = query.message.message_id || 0;

  if (action === "ch") {
    const channel = TG_CHANNELS.find((item) => item.code === channelCode);
    const canToggle =
      ["pending", "edited", "held"].includes(draft.status) ||
      (draft.status === "ready" && (socialPublishIncomplete(draft) || isSocialQueued(draft)));
    if (!channel || !canToggle) {
      await telegramCall(token, "answerCallbackQuery", JSON.stringify({
        callback_query_id: query.id,
        text: channel ? "Bu taslak artık seçilemez" : "Geçersiz kanal",
      }));
      return;
    }
    const current = parseChannels(draft.channels);
    const next = current.includes(channel.id)
      ? current.filter((item) => item !== channel.id)
      : [...current, channel.id];
    if (!next.length) {
      await telegramCall(token, "answerCallbackQuery", JSON.stringify({
        callback_query_id: query.id,
        text: "En az bir kanal seç",
        show_alert: true,
      }));
      return;
    }
    const channels = TG_CHANNELS.map((item) => item.id).filter((id) => next.includes(id)).join(",");
    await prisma.draft.update({ where: { id: draft.id }, data: { channels } });
    await telegramCall(token, "answerCallbackQuery", JSON.stringify({
      callback_query_id: query.id,
      text: `${channel.label} ${next.includes(channel.id) ? "açık" : "kapalı"}`,
    }));
    if (messageId) {
      await telegramCall(
        token,
        "editMessageReplyMarkup",
        JSON.stringify({
          chat_id: chatId,
          message_id: messageId,
          reply_markup: approvalKeyboard(draft.id, channels),
        }),
      );
    }
    return;
  }

  if (action === "hy") {
    if (draft.status === "rejected") {
      await telegramCall(token, "answerCallbackQuery", JSON.stringify({
        callback_query_id: query.id,
        text: "Bu taslak reddedildi",
        show_alert: true,
      }));
      return;
    }
    if (draft.instagramStoryId) {
      await telegramCall(token, "answerCallbackQuery", JSON.stringify({
        callback_query_id: query.id,
        text: "Hikaye zaten gitti",
      }));
      return;
    }
    await telegramCall(token, "answerCallbackQuery", JSON.stringify({
      callback_query_id: query.id,
      text: "Hikaye gönderiliyor",
    }));
    try {
      const published = await publishDraftById(draft.id, { social: "story" });
      await sendTelegramText(
        token,
        chatId,
        published.instagramStoryId
          ? `Hikaye gitti\n\n${published.title}`
          : `Hikaye gitmedi\n\n${published.title}\n\n${published.socialError || "Hata"}`,
      );
    } catch (error) {
      await sendTelegramText(
        token,
        chatId,
        `Hikaye gitmedi\n\n${draft.title}\n\n${error instanceof Error ? error.message : "Hata"}`,
      );
    }
    return;
  }

  if (action === "no") {
    if (!["pending", "edited", "held"].includes(draft.status)) {
      await telegramCall(token, "answerCallbackQuery", JSON.stringify({ callback_query_id: query.id, text: "Bu taslak artık kuyrukta değil" }));
      return;
    }
    await prisma.draft.update({
      where: { id: draft.id },
      data: { status: "rejected", rejectReason: "Telegram'dan reddedildi" },
    });
    await telegramCall(token, "answerCallbackQuery", JSON.stringify({ callback_query_id: query.id, text: "Reddedildi" }));
    if (messageId) await editTelegram(token, chatId, messageId, `Reddedildi\n\n${draft.title}`, hasMedia, noKeyboard());
    return;
  }

  await telegramCall(token, "answerCallbackQuery", JSON.stringify({ callback_query_id: query.id, text: "Sıraya alındı" }));
  if (messageId) await editTelegram(token, chatId, messageId, `Sırada…\n\n${draft.title}`, hasMedia, noKeyboard());

  await withWorkspaceLock(workspace.id, async () => {
    await recoverStalePublishing();
    const live = await prisma.draft.findUnique({ where: { id: draft.id } });
    if (!live || live.workspaceId !== workspace.id) return;

    if (live.status === "rejected") {
      if (messageId) await editTelegram(token, chatId, messageId, `Reddedildi\n\n${live.title}`, hasMedia, noKeyboard());
      return;
    }

    const publishingNow =
      live.status === "publishing" && Date.now() - live.updatedAt.getTime() < 30_000;
    if (publishingNow) {
      if (messageId) await editTelegram(token, chatId, messageId, `Zaten yayınlanıyor…\n\n${live.title}`, hasMedia);
      return;
    }

    if (live.status === "ready" && !socialPublishIncomplete(live)) {
      if (messageId) {
        const { text } = publishSummary(live);
        await editTelegram(token, chatId, messageId, text, hasMedia, noKeyboard());
      }
      return;
    }

    await prisma.draft.update({
      where: { id: live.id },
      data: { status: "publishing" },
    });
    if (messageId) await editTelegram(token, chatId, messageId, `Yayınlanıyor…\n\n${live.title}`, hasMedia, noKeyboard());
    try {
      const published = await publishDraftById(live.id, { social: "queue" });
      const { incomplete, text } = publishSummary(published);
      if (messageId) {
        await editTelegram(
          token,
          chatId,
          messageId,
          text,
          hasMedia,
          incomplete ? approvalKeyboard(published.id, published.channels, true) : noKeyboard(),
        );
      }
    } catch (error) {
      await prisma.draft.update({
        where: { id: live.id },
        data: { status: "edited", socialError: error instanceof Error ? error.message : "Yayın başarısız" },
      }).catch(() => undefined);
      if (messageId) {
        await editTelegram(
          token,
          chatId,
          messageId,
          `Yayın başarısız\n\n${live.title}\n\n${error instanceof Error ? error.message : "Hata"}`,
          hasMedia,
          approvalKeyboard(live.id, live.channels, true),
        );
      }
    }
  });
}
