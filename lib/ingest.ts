import Parser from "rss-parser";
import type { Source, Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  extractArticle,
  extractArticleImage,
  extractArticleVideo,
  extractListLinks,
  extractPublishedAt,
  extractYoutubeUrl,
  fetchText,
  formatSourceDate,
} from "@/lib/extract";
import { fetchAccountPosts, fetchSinglePost } from "@/lib/apify";
import { extractSocialOrWeb } from "@/lib/social";
import { pickSourceImage, pickTopicImage } from "@/lib/images";
import { pickSourceVideo } from "@/lib/video";
import { isJunkFeedTitle, makeDedupeKey, scoreItem, thresholdValue } from "@/lib/quality";
import { rewriteItem } from "@/lib/rewrite";
import { getAiRuntime, requireWorkspace } from "@/lib/workspace";

const rssParser = new Parser({
  timeout: 15000,
  headers: { "User-Agent": "YayinMasasi/1.0 (local news desk)" },
  customFields: {
    item: [
      ["media:content", "media:content"],
      ["media:thumbnail", "media:thumbnail"],
    ],
  },
});

const MAX_NEW_DRAFTS = 30;
const MAX_FEED_ITEMS = 12;
const MAX_PER_SOURCE = 3;
/** passAll (ilçe) kaynakları: bir taramada en fazla bu kadar yeni haber; kalanı sonraki taramada. */
const MAX_PER_PASSALL_SOURCE = 8;
/** Apify (Instagram / Facebook hesabı) kaynakları bu kadar saatte bir çekilir; ücretsiz kredi aylık sınırlı. */
const APIFY_INTERVAL_HOURS = Number(process.env.APIFY_INTERVAL_HOURS || 6);

export type IngestStats = {
  scanned: number;
  created: number;
  skippedLowQuality: number;
  skippedDuplicate: number;
  skippedRewrite: number;
  errors: string[];
};

async function saveIngestSummary(workspaceId: string, stats: IngestStats) {
  await prisma.workspace.update({
    where: { id: workspaceId },
    data: {
      lastIngestAt: new Date(),
      lastIngestSummary: JSON.stringify(stats),
    },
  });
}

function rssImageUrl(item: any) {
  const enclosure = item.enclosure;
  if (
    enclosure?.url &&
    (/image/i.test(enclosure.type || "") || /\.(jpe?g|png|webp|gif)(\?|$)/i.test(enclosure.url))
  ) {
    return enclosure.url;
  }
  const media = item["media:content"] as { $?: { url?: string; type?: string } } | Array<{ $?: { url?: string; type?: string } }> | undefined;
  const mediaNode = Array.isArray(media) ? media[0] : media;
  const mediaUrl = mediaNode?.$?.url || "";
  if (mediaUrl && (/image/i.test(mediaNode?.$?.type || "") || /\.(jpe?g|png|webp|gif)(\?|$)/i.test(mediaUrl))) {
    return mediaUrl;
  }
  const thumb = item["media:thumbnail"] as { $?: { url?: string } } | undefined;
  return thumb?.$?.url || "";
}

function rssVideoUrl(item: any) {
  const enclosure = item.enclosure;
  if (enclosure?.url && (/video/i.test(enclosure.type || "") || /\.(mp4|m4v|mov)(\?|$)/i.test(enclosure.url))) {
    return enclosure.url;
  }
  const media = item["media:content"] as { $?: { url?: string; type?: string } } | undefined;
  const mediaUrl = media?.$?.url || "";
  if (mediaUrl && (/video/i.test(media?.$?.type || "") || /\.(mp4|m4v|mov)(\?|$)/i.test(mediaUrl))) {
    return mediaUrl;
  }
  return "";
}

function rssPublishedAt(item: { isoDate?: string; pubDate?: string }) {
  const raw = item.isoDate || item.pubDate || "";
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

type CandidateItem = {
  title: string;
  content: string;
  url: string;
  publishedAt: Date | null;
  imageUrl?: string;
  videoUrl?: string;
};

async function collectFromSource(source: Source, limit = MAX_FEED_ITEMS, workspace?: Workspace): Promise<CandidateItem[]> {
  if (source.type === "apify_instagram" || source.type === "apify_facebook") {
    // Ücretli kaynak: hesap başına en fazla APIFY_INTERVAL_HOURS'ta bir, az sayıda gönderi.
    const token = (workspace?.apifyToken || "").trim();
    if (!token) throw new Error("Apify anahtarı yok (Yapay zeka API sayfası).");
    const due = !source.lastFetchedAt || Date.now() - source.lastFetchedAt.getTime() >= APIFY_INTERVAL_HOURS * 3600_000;
    if (!due) return [];
    await prisma.source.update({ where: { id: source.id }, data: { lastFetchedAt: new Date() } });
    const posts = await fetchAccountPosts({
      token,
      platform: source.type === "apify_instagram" ? "instagram" : "facebook",
      handle: source.handle || source.url,
      author: source.name.replace(/\s*\((Instagram|Facebook)\)$/i, ""),
      limit: 3,
      newerThanDays: 1,
    });
    return posts;
  }

  if (source.type === "rss") {
    const feed = await rssParser.parseURL(source.url);
    const items = (feed.items || []).slice(0, Math.max(1, limit));
    const collected = [];
    for (const item of items) {
      const url = item.link || source.url;
      let content = (item.contentSnippet || item.content || item.summary || "").replace(/<[^>]+>/g, " ").trim();
      let title = item.title || "Başlıksız";
      let imageUrl = "";
      let videoUrl = rssVideoUrl(item);
      if (url) {
        try {
          const html = await fetchText(url);
          if (content.length < 220) {
            const extracted = extractArticle(html, title);
            title = extracted.title || title;
            content = extracted.content || content;
          }
          imageUrl = extractArticleImage(html, url) || rssImageUrl(item);
          videoUrl = videoUrl || extractArticleVideo(html, url) || extractYoutubeUrl(html, url);
        } catch {
          // RSS özeti yeter
        }
        imageUrl = imageUrl || rssImageUrl(item);
      }
      collected.push({
        title,
        content,
        url,
        imageUrl,
        videoUrl,
        publishedAt: rssPublishedAt(item),
      });
    }
    return collected;
  }

  if (source.type === "html_list") {
    // RSS'i olmayan site: liste sayfasındaki haber linkleri tek tek okunur
    const listHtml = await fetchText(source.url);
    const links = extractListLinks(listHtml, source.url, source.linkPattern, Math.max(1, limit));
    if (!links.length) throw new Error("Liste sayfasında haber linki bulunamadı; link deseni ayarla.");
    const collected: CandidateItem[] = [];
    for (const url of links) {
      // Zaten işlenmiş linkleri yeniden indirmeye gerek yok (dedupeKey başlığa bağlı; URL ile ön kontrol)
      const known = await prisma.rawItem.findFirst({ where: { sourceId: source.id, url }, select: { id: true } });
      if (known) continue;
      try {
        const html = await fetchText(url);
        const extracted = extractArticle(html, "");
        if (!extracted.title || extracted.content.length < 80) continue;
        collected.push({
          title: extracted.title,
          content: extracted.content,
          url,
          imageUrl: extractArticleImage(html, url),
          videoUrl: extractArticleVideo(html, url) || extractYoutubeUrl(html, url),
          publishedAt: extractPublishedAt(html),
        });
      } catch {
        // tek sayfa okunamadıysa diğerlerine devam
      }
    }
    return collected;
  }

  const extracted = await extractSocialOrWeb(source.url || source.handle, source.name);
  return [
    {
      title: extracted.title,
      content: extracted.content,
      url: extracted.url,
      publishedAt: new Date(),
    },
  ];
}

async function processCandidate(
  workspace: Workspace,
  source: Source,
  item: CandidateItem,
  stats: IngestStats,
  override?: { mode?: string; stance?: string },
) {
  stats.scanned += 1;
  const mode = override?.mode || source.mode || "haber";
  const stance = override?.stance || source.stance || "dengeli";
  if (isJunkFeedTitle(item.title) || !item.title.trim()) {
    stats.skippedLowQuality += 1;
    return false;
  }
  // Aynı kişinin Instagram ve Facebook'taki aynı paylaşımı tek haber olsun: sosyal hesaplarda anahtar yalnızca metinden.
  const dedupeKey = source.type.startsWith("apify_")
    ? makeDedupeKey(item.title, "https://sosyal-hesap.local/")
    : makeDedupeKey(item.title, item.url);
  const existing = await prisma.rawItem.findUnique({ where: { dedupeKey } });
  if (existing) {
    stats.skippedDuplicate += 1;
    return false;
  }

  const qualityScore = scoreItem({
    workspace,
    source,
    title: item.title,
    content: item.content,
    publishedAt: item.publishedAt,
  });
  const raw = await prisma.rawItem.create({
    data: {
      workspaceId: workspace.id,
      sourceId: source.id,
      title: item.title,
      content: item.content,
      url: item.url,
      publishedAt: item.publishedAt,
      qualityScore,
      dedupeKey,
      // passAll kaynaklarında kalite eşiği uygulanmaz: her haber onaya düşer, karar Telegram'da verilir
      status:
        !source.passAll && mode !== "yorum" && !override && qualityScore < thresholdValue(workspace.qualityThreshold)
          ? "skipped"
          : "ingested",
    },
  });

  if (raw.status === "skipped") {
    stats.skippedLowQuality += 1;
    return false;
  }

  const settings = await getAiRuntime(workspace.id);
  const rewritten = await rewriteItem({
    workspace,
    settings,
    title: item.title,
    content: item.content,
    sourceName: source.name,
    sourceUrl: item.url,
    publishedAt: item.publishedAt,
    // Elle atılan link (override) ve yorum kaynakları: "Urfa geçmiyor" diye atlanmaz.
    alwaysLocal: source.passAll || mode === "yorum" || Boolean(override),
    mode,
    stance,
  });

  if (rewritten.skip) {
    await prisma.rawItem.update({ where: { id: raw.id }, data: { status: "skipped" } });
    stats.skippedRewrite += 1;
    return false;
  }

  const draft = await prisma.draft.create({
    data: {
      workspaceId: workspace.id,
      rawItemId: raw.id,
      title: rewritten.title,
      summary: rewritten.summary,
      body: rewritten.body,
      captionX: rewritten.captionX,
      captionInstagram: rewritten.captionInstagram,
      captionFacebook: rewritten.captionFacebook,
      sourceName: source.name,
      sourceUrl: item.url,
      sourceDate: formatSourceDate(item.publishedAt),
      personName: rewritten.personName,
      topicHint: rewritten.topicHint,
      eventType: rewritten.eventType,
      hook: rewritten.hook,
      status: "pending",
      channels: "site,instagram,facebook,x",
    },
  });

  const imageInput = {
    draftId: draft.id,
    personName: rewritten.personName,
    topicHint: rewritten.topicHint,
    title: rewritten.title,
    summary: rewritten.summary,
    settings,
    sourceUrl: item.url,
    sourceImageUrl: item.imageUrl,
  };
  const [sourceImage, topicImage, sourceVideo] = await Promise.all([
    pickSourceImage(imageInput),
    pickTopicImage(imageInput),
    pickSourceVideo({ draftId: draft.id, sourceUrl: item.url, sourceVideoUrl: item.videoUrl }),
  ]);
  for (const image of [sourceVideo, sourceImage, topicImage]) {
    if (!image) continue;
    await prisma.draftAsset.create({
      data: {
        draftId: draft.id,
        path: image.path,
        kind: image.kind,
        reason: image.reason,
        remoteUrl: image.remoteUrl,
      },
    });
  }

  await prisma.rawItem.update({ where: { id: raw.id }, data: { status: "drafted" } });
  stats.created += 1;
  const { notifyDraftForApproval } = await import("@/lib/telegram");
  await notifyDraftForApproval(draft.id).catch(() => undefined);
  return true;
}

export async function runIngest(workspaceId: string): Promise<IngestStats> {
  const workspace = await requireWorkspace(workspaceId);
  const stats: IngestStats = {
    scanned: 0,
    created: 0,
    skippedLowQuality: 0,
    skippedDuplicate: 0,
    skippedRewrite: 0,
    errors: [],
  };

  const sources = [...workspace.sources]
    .filter((source) => source.trust !== "blocked")
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  if (sources.length === 0) {
    stats.errors.push("Aktif kaynak yok. Kaynaklar sayfasından RSS veya link ekle.");
    await saveIngestSummary(workspaceId, stats);
    return stats;
  }

  try {
    for (const source of sources) {
      if (stats.created >= MAX_NEW_DRAFTS) break;
      try {
        const items = await collectFromSource(source, MAX_FEED_ITEMS, workspace);
        const ranked = [...items].sort((a, b) => {
          const scoreA = scoreItem({ workspace, source, title: a.title, content: a.content, publishedAt: a.publishedAt });
          const scoreB = scoreItem({ workspace, source, title: b.title, content: b.content, publishedAt: b.publishedAt });
          return scoreB - scoreA;
        });
        let fromThis = 0;
        const perSource = source.passAll ? MAX_PER_PASSALL_SOURCE : MAX_PER_SOURCE;
        for (const item of ranked) {
          if (stats.created >= MAX_NEW_DRAFTS || fromThis >= perSource) break;
          const made = await processCandidate(workspace, source, item, stats);
          if (made) fromThis += 1;
        }
      } catch (error) {
        stats.errors.push(`${source.name}: ${error instanceof Error ? error.message : "okunamadı"}`);
      }
    }
  } finally {
    await saveIngestSummary(workspaceId, stats);
  }
  return stats;
}

export async function ingestSingleUrl(workspaceId: string, rawUrl: string, opts?: { mode?: string; stance?: string }) {
  const workspace = await requireWorkspace(workspaceId);
  const url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("Geçerli bir http(s) linki yaz.");
  }
  let source = workspace.sources.find((item) => item.name === "Elle eklenen");
  if (!source) {
    source = await prisma.source.create({
      data: {
        workspaceId,
        type: "news_url",
        platform: "web",
        name: "Elle eklenen",
        url,
        trust: "primary",
      },
    });
  }
  let item: CandidateItem;
  try {
    const extracted = await extractSocialOrWeb(url, source.name);
    item = { ...extracted, publishedAt: new Date() };
  } catch (error) {
    // Instagram / Facebook giriş duvarı: Apify anahtarı varsa gönderiyi oradan al.
    const token = workspace.apifyToken.trim();
    if (!token || !/instagram\.com|facebook\.com|fb\.watch/i.test(url)) throw error;
    const post = await fetchSinglePost(token, url);
    if (!post) throw error;
    item = { ...post, publishedAt: post.publishedAt || new Date() };
  }
  const stats: IngestStats = {
    scanned: 0,
    created: 0,
    skippedLowQuality: 0,
    skippedDuplicate: 0,
    skippedRewrite: 0,
    errors: [],
  };
  await processCandidate(workspace, source, item, stats, opts);
  await saveIngestSummary(workspaceId, stats);
  if (stats.created === 0) {
    if (stats.skippedDuplicate) throw new Error("Bu haber zaten kuyrukta veya sitede işlendi.");
    if (stats.skippedLowQuality) throw new Error("Kalite eşiğinin altında kaldı.");
    if (stats.skippedRewrite) throw new Error("Yapay zeka bunu haber olarak atladı.");
  }
  return stats;
}
