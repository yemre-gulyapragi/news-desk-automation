import type { Bulletin, Workspace } from "@prisma/client";
import type { BulletinScript } from "@/lib/bulletin/script";
import { turkishLongDate } from "@/lib/bulletin/time";
import { telegramCall } from "@/lib/telegram";
import { readVideoFile } from "@/lib/video";

const MAX_TELEGRAM_VIDEO = 49 * 1024 * 1024;

export function bulletinKeyboard(bulletinId: string, opts?: { retry?: boolean }) {
  return {
    inline_keyboard: [
      [
        { text: opts?.retry ? "🔁 Eksikleri yayınla" : "✅ Yayınla", callback_data: `bo:${bulletinId}` },
        { text: "❌ Reddet", callback_data: `bn:${bulletinId}` },
      ],
      [{ text: "♻️ Yeniden üret", callback_data: `br:${bulletinId}` }],
    ],
  };
}

export function emptyKeyboard() {
  return { inline_keyboard: [] as { text: string; callback_data: string }[][] };
}

function telegramTarget(workspace: Workspace) {
  const token = workspace.telegramBotToken.trim();
  const chatId = workspace.telegramChatId.trim();
  if (!token || !chatId) return null;
  return { token, chatId };
}

export function anchorLabel(provider: string, anchorName = "") {
  if (provider === "wav2lip") return `yedek erkek${anchorName ? ` · ${anchorName}` : ""} (Wav2Lip)`;
  if (provider === "kaggle") return `ana${anchorName ? ` · ${anchorName}` : ""} (Kaggle)`;
  return "yok (marka kartı)";
}

export function voiceLabel(provider: string, voice: string) {
  if (!provider) return "";
  if (provider === "piper") return `Piper${voice ? ` (${voice})` : ""}`;
  const short = voice.replace(/^tr-TR-/, "").replace(/Neural$/, "");
  return `Edge${short ? ` (${short})` : ""}`;
}

export function anchorNameFor(
  provider: string,
  workspace: Pick<Workspace, "anchorPrimaryName" | "anchorSecondaryName">,
) {
  if (provider === "kaggle") return workspace.anchorPrimaryName;
  if (provider === "wav2lip") return workspace.anchorSecondaryName;
  return "";
}

export function bulletinSummaryText(
  bulletin: Bulletin,
  script: BulletinScript,
  head: string,
  workspace?: Pick<Workspace, "anchorPrimaryName" | "anchorSecondaryName">,
) {
  const anchorName = workspace ? anchorNameFor(bulletin.avatarProvider, workspace) : "";
  const lines = script.items.map((item, index) => `${index + 1}. ${item.headline || item.line1}`);
  const meta = [
    bulletin.ttsProvider ? `Ses: ${voiceLabel(bulletin.ttsProvider, bulletin.voice)}` : "",
    `Spiker: ${anchorLabel(bulletin.avatarProvider, anchorName)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return `${head}\n\nAkşam Bülteni · ${turkishLongDate(bulletin.date)}\n\n${lines.join("\n")}\n\n${meta}`.slice(0, 1024);
}

export async function sendBulletinText(workspace: Workspace, text: string) {
  const target = telegramTarget(workspace);
  if (!target) return null;
  return telegramCall(target.token, "sendMessage", JSON.stringify({ chat_id: target.chatId, text: text.slice(0, 4000) }));
}

/** Bülten videosunu onay butonlarıyla gönderir; message_id döner. */
export async function sendBulletinForApproval(
  workspace: Workspace,
  bulletin: Bulletin,
  script: BulletinScript,
  head: string,
) {
  const target = telegramTarget(workspace);
  if (!target) return { ok: false as const, messageId: "", error: "Telegram bağlı değil" };
  const caption = bulletinSummaryText(bulletin, script, head, workspace);
  const keyboard = bulletinKeyboard(bulletin.id);
  const file = bulletin.finalVideoPath ? await readVideoFile(bulletin.finalVideoPath).catch(() => null) : null;
  if (file?.length && file.length < MAX_TELEGRAM_VIDEO) {
    const form = new FormData();
    form.append("chat_id", target.chatId);
    form.append("caption", caption);
    form.append("reply_markup", JSON.stringify(keyboard));
    form.append("supports_streaming", "true");
    form.append("width", "1080");
    form.append("height", "1920");
    form.append("video", new Blob([new Uint8Array(file)], { type: "video/mp4" }), "bulten.mp4");
    const sent = await telegramCall(target.token, "sendVideo", form, false);
    if (sent.ok) return { ok: true as const, messageId: String(sent.result?.message_id || ""), error: "" };
  }
  const sent = await telegramCall(
    target.token,
    "sendMessage",
    JSON.stringify({ chat_id: target.chatId, text: caption, reply_markup: keyboard }),
  );
  if (sent.ok) return { ok: true as const, messageId: String(sent.result?.message_id || ""), error: "" };
  return { ok: false as const, messageId: "", error: sent.description || "Telegram gönderilemedi" };
}

export async function editBulletinMessage(
  workspace: Workspace,
  messageId: string,
  text: string,
  keyboard: ReturnType<typeof bulletinKeyboard> | ReturnType<typeof emptyKeyboard> = emptyKeyboard(),
) {
  const target = telegramTarget(workspace);
  if (!target || !messageId) return;
  const base = { chat_id: target.chatId, message_id: Number(messageId), reply_markup: keyboard };
  const edited = await telegramCall(target.token, "editMessageCaption", JSON.stringify({ ...base, caption: text.slice(0, 1024) }));
  if (!edited.ok) {
    await telegramCall(target.token, "editMessageText", JSON.stringify({ ...base, text: text.slice(0, 4000) })).catch(() => undefined);
  }
}

export async function answerCallback(token: string, callbackId: string, text: string, alert = false) {
  await telegramCall(
    token,
    "answerCallbackQuery",
    JSON.stringify({ callback_query_id: callbackId, text, show_alert: alert }),
  ).catch(() => undefined);
}
