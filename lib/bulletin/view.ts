import type { Bulletin } from "@prisma/client";
import { prisma } from "@/lib/db";
import { fallbackMinute, parseLog } from "@/lib/bulletin/pipeline";
import { bulletinCoverPath, bulletinScriptOf } from "@/lib/bulletin/publish";
import { loadDraftsByIds } from "@/lib/bulletin/select";
import { istanbulDateTime } from "@/lib/bulletin/time";

export const BULLETIN_STATUS_LABELS: Record<string, string> = {
  selecting: "Haber seçiliyor",
  scripted: "Metin hazır",
  voiced: "Ses hazır",
  avatar_pending: "Spiker bekleniyor",
  avatar_ready: "Spiker hazır",
  rendered: "Video hazır",
  awaiting_approval: "Onay bekliyor",
  approved: "Onaylandı",
  published: "Yayınlandı",
  rejected: "Reddedildi",
  failed: "Başarısız",
};

function parseIds(raw: string): string[] {
  try {
    const data = JSON.parse(raw || "[]");
    return Array.isArray(data) ? data.map(String) : [];
  } catch {
    return [];
  }
}

export async function bulletinView(bulletin: Bulletin) {
  const script = bulletinScriptOf(bulletin);
  const [drafts, workspace] = await Promise.all([
    loadDraftsByIds(parseIds(bulletin.draftIds)),
    prisma.workspace.findUnique({ where: { id: bulletin.workspaceId } }),
  ]);
  const fallbackAt = workspace ? istanbulDateTime(bulletin.date, fallbackMinute(workspace, bulletin.date)) : null;
  let duration = 0;
  try {
    duration = Number((JSON.parse(bulletin.wordTimings || "{}") as { duration?: number }).duration || 0);
  } catch {
    duration = 0;
  }
  return {
    id: bulletin.id,
    workspaceId: bulletin.workspaceId,
    date: bulletin.date,
    status: bulletin.status,
    statusLabel: BULLETIN_STATUS_LABELS[bulletin.status] || bulletin.status,
    error: bulletin.error,
    log: parseLog(bulletin.log),
    script,
    scriptText: bulletin.scriptText,
    ttsProvider: bulletin.ttsProvider,
    voice: bulletin.voice,
    avatarProvider: bulletin.avatarProvider,
    anchorVideoUrl: bulletin.avatarVideoPath || "",
    avatarClaimedAt: bulletin.avatarClaimedAt,
    avatarFallbackAt: bulletin.avatarFallbackAt,
    avatarJobError: bulletin.avatarJobError,
    fallbackAt,
    anchorName:
      bulletin.avatarProvider === "kaggle"
        ? workspace?.anchorPrimaryName || ""
        : bulletin.avatarProvider === "wav2lip"
          ? workspace?.anchorSecondaryName || ""
          : "",
    audioUrl: bulletin.audioPath ? `/api/bulletins/${bulletin.id}/audio` : "",
    videoUrl: bulletin.finalVideoPath ? `/api/bulletins/${bulletin.id}/video.mp4` : "",
    coverUrl: bulletin.finalVideoPath ? bulletinCoverPath(bulletin.id) : "",
    audioDuration: duration,
    telegramMessageId: bulletin.telegramMessageId,
    instagramPostId: bulletin.instagramPostId,
    instagramStoryId: bulletin.instagramStoryId,
    facebookPostId: bulletin.facebookPostId,
    scheduledFor: bulletin.scheduledFor,
    publishedAt: bulletin.publishedAt,
    createdAt: bulletin.createdAt,
    updatedAt: bulletin.updatedAt,
    drafts: drafts.map((draft) => ({
      id: draft.id,
      title: draft.title,
      summary: draft.summary,
      topicHint: draft.topicHint,
      sourceName: draft.sourceName,
      qualityScore: draft.rawItem?.qualityScore || 0,
      hasVideo: draft.assets.some((item) => item.kind === "video" || /\.(mp4|mov|m4v)(\?|$)/i.test(item.path)),
    })),
  };
}

export type BulletinViewData = Awaited<ReturnType<typeof bulletinView>>;
