import { prisma } from "@/lib/db";
import { istanbulNowMinutes, withinPublishHours } from "@/lib/hours";
import { ensureDraftCover } from "@/lib/images";
import { publishDraftToSite } from "@/lib/site-publish";
import { publishDraftToSocial } from "@/lib/social-publish";

const STALE_PUBLISHING_MS = 180_000;
export const SOCIAL_GAP_MS = 30 * 60 * 1000;
/** Sıra beklemeden paylaşılan haber türleri. */
const URGENT_EVENT_TYPES = ["son_dakika", "kaza", "asayis"];
/** Instagram / Facebook'ta en çok etkileşim alan saatler (İstanbul): 12:00-14:00 ve 19:00-22:30. */
const PEAK_WINDOWS: [number, number][] = [
  [12 * 60, 14 * 60],
  [19 * 60, 22 * 60 + 30],
];

/** Sosyal sıradaki iki paylaşım arası dakika: yoğun saatte 20, diğer saatlerde 40. */
export function socialGapMinutes(now = new Date()) {
  const minute = istanbulNowMinutes(now);
  return PEAK_WINDOWS.some(([start, end]) => minute >= start && minute < end) ? 20 : 40;
}

type PublishOpts = { social?: "now" | "queue" | "story" };

type PublishResult = {
  id: string;
  title: string;
  status: string;
  channels: string;
  siteSlug: string;
  siteError: string;
  facebookPostId: string;
  instagramPostId: string;
  instagramStoryId: string;
  xPostId: string;
  socialError: string;
  socialQueuedAt: Date | null;
};

type SocialSkip = { skipped: "hours" | "wait" | "empty" | "accounts"; waitMin?: number };

/** Site yayını olunca herkese açık Telegram kanalına da gönder (arka planda, bir kez). */
function announceOnChannel(draftId: string) {
  void import("@/lib/telegram")
    .then(({ postDraftToChannel }) => postDraftToChannel(draftId))
    .catch((error) => console.error("Telegram kanal:", error));
}

function channelList(channels?: string | null) {
  return (channels || "site,instagram,facebook,x").split(",").filter(Boolean);
}

function wantsSocial(channels?: string | null) {
  const list = channelList(channels);
  return list.includes("instagram") || list.includes("facebook") || list.includes("x");
}

export function isSocialQueued(draft: {
  socialQueuedAt?: Date | string | null;
  facebookPostId?: string | null;
  instagramPostId?: string | null;
  instagramStoryId?: string | null;
  xPostId?: string | null;
  channels?: string | null;
}) {
  if (!draft.socialQueuedAt) return false;
  const list = channelList(draft.channels);
  return (
    (list.includes("facebook") && !String(draft.facebookPostId || "").trim()) ||
    (list.includes("instagram") && !String(draft.instagramPostId || "").trim()) ||
    (list.includes("instagram") && !String(draft.instagramStoryId || "").trim()) ||
    (list.includes("x") && !String(draft.xPostId || "").trim())
  );
}

export function socialPublishIncomplete(draft: {
  channels?: string | null;
  facebookPostId?: string | null;
  instagramPostId?: string | null;
  instagramStoryId?: string | null;
  xPostId?: string | null;
  socialError?: string | null;
  socialQueuedAt?: Date | string | null;
}) {
  if (isSocialQueued(draft) && !String(draft.socialError || "").trim()) return false;
  const channels = channelList(draft.channels);
  const facebookMissing = channels.includes("facebook") && !String(draft.facebookPostId || "").trim();
  const instagramMissing = channels.includes("instagram") && !String(draft.instagramPostId || "").trim();
  const storyMissing = channels.includes("instagram") && !String(draft.instagramStoryId || "").trim();
  const xMissing = channels.includes("x") && !String(draft.xPostId || "").trim();
  return Boolean(String(draft.socialError || "").trim()) || facebookMissing || instagramMissing || storyMissing || xMissing;
}

export async function recoverStalePublishing(maxAgeMs = STALE_PUBLISHING_MS) {
  const cutoff = new Date(Date.now() - maxAgeMs);
  const result = await prisma.draft.updateMany({
    where: { status: "publishing", updatedAt: { lt: cutoff } },
    data: { status: "edited", socialError: "Yayın yarıda kaldı. Tekrar onayla." },
  });
  return result.count;
}

async function minutesSinceLastSocial(workspaceId: string) {
  const last = await prisma.draft.findFirst({
    where: { workspaceId, socialPublishedAt: { not: null } },
    orderBy: { socialPublishedAt: "desc" },
    select: { socialPublishedAt: true },
  });
  if (!last?.socialPublishedAt) return Number.POSITIVE_INFINITY;
  return (Date.now() - last.socialPublishedAt.getTime()) / 60000;
}

export async function enqueueMissingSocial(workspaceId: string) {
  await recoverStalePublishing();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const drafts = await prisma.draft.findMany({
    where: {
      workspaceId,
      status: { in: ["ready", "edited"] },
      updatedAt: { gte: since },
    },
    orderBy: { updatedAt: "desc" },
    take: 40,
  });
  for (const draft of drafts) {
    if (!wantsSocial(draft.channels)) continue;
    const list = channelList(draft.channels);
    const missing =
      (list.includes("facebook") && !draft.facebookPostId) ||
      (list.includes("instagram") && !draft.instagramPostId) ||
      (list.includes("instagram") && !draft.instagramStoryId) ||
      (list.includes("x") && !draft.xPostId);
    if (!missing) continue;
    if (!draft.socialQueuedAt) {
      await prisma.draft.update({
        where: { id: draft.id },
        data: { socialQueuedAt: new Date(), socialError: "" },
      });
    }
  }
  return releaseNextSocial(workspaceId);
}

export async function retryIncompleteSocial(workspaceId: string) {
  return enqueueMissingSocial(workspaceId);
}

export async function releaseNextSocial(workspaceId: string): Promise<PublishResult | SocialSkip | null> {
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!workspace) return null;
  if (!withinPublishHours(workspace.publishHours)) {
    return { skipped: "hours" as const };
  }
  const connectedSocial = await prisma.destinationAccount.count({
    where: { workspaceId, status: "connected", platform: { in: ["facebook", "instagram", "x"] } },
  });
  if (!connectedSocial) {
    return { skipped: "accounts" as const };
  }
  const queued = {
    workspaceId,
    status: "ready",
    socialQueuedAt: { not: null },
    OR: [
      { facebookPostId: "", channels: { contains: "facebook" } },
      { instagramPostId: "", channels: { contains: "instagram" } },
      { instagramStoryId: "", channels: { contains: "instagram" } },
      { xPostId: "", channels: { contains: "x" } },
    ],
  };
  // Acil haber (son dakika, kaza, asayiş) sıra beklemez; diğerleri yoğun saatte daha sık, sakin saatte seyrek çıkar.
  const urgent = await prisma.draft.findFirst({
    where: { ...queued, eventType: { in: URGENT_EVENT_TYPES } },
    orderBy: { socialQueuedAt: "asc" },
  });
  if (!urgent) {
    const waitMin = socialGapMinutes() - (await minutesSinceLastSocial(workspaceId));
    if (waitMin > 0) {
      return { skipped: "wait" as const, waitMin: Math.ceil(waitMin) };
    }
  }

  const next = urgent || (await prisma.draft.findFirst({ where: queued, orderBy: { socialQueuedAt: "asc" } }));
  if (!next || !isSocialQueued(next)) {
    return { skipped: "empty" as const };
  }
  return publishDraftById(next.id, { social: "now" });
}

export async function releaseDueSocial() {
  await recoverStalePublishing();
  const workspaces = await prisma.workspace.findMany({ select: { id: true, name: true } });
  const results = [];
  for (const workspace of workspaces) {
    const released = await releaseNextSocial(workspace.id);
    results.push({
      workspaceId: workspace.id,
      name: workspace.name,
      title: released && "title" in released ? released.title : "",
      skipped: released && "skipped" in released ? released.skipped : "",
      facebookPostId: released && "facebookPostId" in released ? released.facebookPostId : "",
      instagramPostId: released && "instagramPostId" in released ? released.instagramPostId : "",
      socialError: released && "socialError" in released ? released.socialError : "",
    });
  }
  return { workspaces: workspaces.length, results };
}

export async function publishDraftById(id: string, opts: PublishOpts = {}): Promise<PublishResult> {
  const socialMode = opts.social ?? "now";
  const current = await prisma.draft.findUnique({ where: { id } });
  if (!current) throw new Error("Taslak bulunamadı");

  try {
    if (socialMode === "story") {
      await ensureDraftCover(id);
      const draft = await prisma.draft.findUniqueOrThrow({ where: { id } });
      const social = await publishDraftToSocial(draft, ["instagram"], { storyOnly: true });
      return await prisma.draft.update({
        where: { id },
        data: {
          instagramStoryId: social.instagramStoryId,
          socialError: social.error,
        },
        include: {
          rawItem: { include: { source: true } },
          assets: { orderBy: { createdAt: "desc" } },
        },
      });
    }

    await ensureDraftCover(id);
    let draft = await prisma.draft.findUniqueOrThrow({
      where: { id },
      include: {
        rawItem: { include: { source: true } },
        assets: { orderBy: { createdAt: "desc" } },
      },
    });

    const channels = channelList(draft.channels);
    let siteError = draft.siteError;
    let siteSlug = draft.siteSlug;

    if (channels.includes("site")) {
      const yayin = await publishDraftToSite(draft);
      if (yayin.ok) {
        siteSlug = yayin.slug || siteSlug || "";
        siteError = "";
        await prisma.draft.update({
          where: { id },
          data: { siteSlug, siteError: "" },
        });
        draft = await prisma.draft.findUniqueOrThrow({
          where: { id },
          include: {
            rawItem: { include: { source: true } },
            assets: { orderBy: { createdAt: "desc" } },
          },
        });
      } else if (!siteSlug) {
        siteError = yayin.error ?? "Site yayınlanamadı";
      } else {
        siteError = yayin.error ?? siteError;
      }
    }

    const siteFailed = channels.includes("site") && Boolean(siteError);
    const nextStatus = siteFailed
      ? current.status === "ready"
        ? "ready"
        : current.status === "held"
          ? "held"
          : "edited"
      : "ready";

    if (socialMode === "queue" && wantsSocial(draft.channels) && !siteFailed) {
      if (siteSlug) announceOnChannel(id);
      await prisma.draft.update({
        where: { id },
        data: {
          status: nextStatus,
          siteSlug,
          siteError,
          socialQueuedAt: current.socialQueuedAt || new Date(),
          socialError: "",
        },
      });
      const released = await releaseNextSocial(current.workspaceId);
      if (released && "id" in released && released.id === id) return released;
      return prisma.draft.findUniqueOrThrow({
        where: { id },
        include: {
          rawItem: { include: { source: true } },
          assets: { orderBy: { createdAt: "desc" } },
        },
      });
    }

    if (siteSlug) announceOnChannel(id);
    const social = await publishDraftToSocial(draft, channels);
    const stillQueued = wantsSocial(draft.channels) && socialPublishIncomplete({
      ...draft,
      ...social,
      socialQueuedAt: null,
      socialError: social.error,
    });

    return await prisma.draft.update({
      where: { id },
      data: {
        status: nextStatus,
        siteSlug,
        siteError,
        facebookPostId: social.facebookPostId,
        instagramPostId: social.instagramPostId,
        instagramStoryId: social.instagramStoryId,
        xPostId: social.xPostId,
        socialError: social.error,
        socialQueuedAt: stillQueued ? current.socialQueuedAt || new Date() : null,
        socialPublishedAt:
          social.facebookPostId || social.instagramPostId || social.instagramStoryId || social.xPostId
            ? new Date()
            : current.socialPublishedAt,
      },
      include: {
        rawItem: { include: { source: true } },
        assets: { orderBy: { createdAt: "desc" } },
      },
    });
  } catch (error) {
    const live = await prisma.draft.findUnique({ where: { id } }).catch(() => null);
    if (live?.status === "publishing") {
      await prisma.draft
        .update({
          where: { id },
          data: {
            status: "edited",
            socialError: error instanceof Error ? error.message : "Yayın başarısız",
          },
        })
        .catch(() => undefined);
    }
    throw error;
  }
}
