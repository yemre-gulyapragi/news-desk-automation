/**
 * Apify ile herkese açık Instagram / Facebook hesaplarının son gönderileri. Resmi API başkasının hesabını vermez;
 * Apify ücretsiz planı aylık küçük bir kredi verir, bu yüzden her hesap seyrek ve az gönderiyle çekilir.
 */
const API = "https://api.apify.com/v2/acts";
const ACTORS = {
  instagram: process.env.APIFY_INSTAGRAM_ACTOR || "apify~instagram-scraper",
  facebook: process.env.APIFY_FACEBOOK_ACTOR || "apify~facebook-posts-scraper",
} as const;

export type ApifyPlatform = keyof typeof ACTORS;

export type SocialPost = {
  title: string;
  content: string;
  url: string;
  publishedAt: Date | null;
  imageUrl?: string;
  videoUrl?: string;
};

export function profileUrl(platform: ApifyPlatform, handle: string) {
  const clean = handle.trim().replace(/^@/, "").replace(/^https?:\/\/(www\.)?(instagram|facebook)\.com\//i, "").replace(/\/.*$/, "");
  return platform === "instagram" ? `https://www.instagram.com/${clean}/` : `https://www.facebook.com/${clean}`;
}

function firstString(...values: unknown[]) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function toDate(value: unknown): Date | null {
  if (typeof value === "number") return new Date(value > 1e12 ? value : value * 1000);
  if (typeof value === "string" && value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function titleFrom(text: string, author: string) {
  const line = text.split("\n").map((l) => l.trim()).find((l) => l.length > 10) || text;
  const clean = line.replace(/#\S+/g, "").replace(/\s+/g, " ").trim();
  const cut = clean.length > 100 ? `${clean.slice(0, clean.lastIndexOf(" ", 100) > 40 ? clean.lastIndexOf(" ", 100) : 100)}…` : clean;
  return cut || `${author} paylaşımı`;
}

function normalize(platform: ApifyPlatform, item: Record<string, unknown>, author: string): SocialPost | null {
  const media = Array.isArray(item.media) ? (item.media as Record<string, unknown>[]) : [];
  const text = firstString(item.caption, item.text, item.message, item.postText, item.description);
  const url = firstString(item.url, item.postUrl, item.topLevelUrl, item.facebookUrl, item.permalink);
  if (!text || !url) return null;
  const image = firstString(
    item.displayUrl,
    item.imageUrl,
    item.image,
    item.full_picture,
    media[0]?.thumbnail,
    (media[0]?.photo_image as Record<string, unknown> | undefined)?.uri,
    Array.isArray(item.images) ? (item.images as unknown[])[0] : "",
  );
  const video = firstString(item.videoUrl, item.video, media.find((m) => typeof m.videoUrl === "string")?.videoUrl);
  return {
    title: titleFrom(text, author),
    content: `${author} ${platform === "instagram" ? "Instagram" : "Facebook"} hesabından paylaştı:\n\n${text}`,
    url,
    publishedAt: toDate(item.timestamp ?? item.time ?? item.date ?? item.publishedAt ?? item.createdAt),
    imageUrl: image || undefined,
    videoUrl: video || undefined,
  };
}

async function runActor(token: string, platform: ApifyPlatform, input: Record<string, unknown>) {
  const response = await fetch(`${API}/${ACTORS[platform]}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}&clean=1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(290_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Apify ${response.status}: ${text.replace(/\s+/g, " ").slice(0, 200)}`);
  const data = JSON.parse(text) as unknown;
  return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}

/** Hesabın son gönderileri (en fazla limit, son newerThanDays gün). */
export async function fetchAccountPosts(input: {
  token: string;
  platform: ApifyPlatform;
  handle: string;
  author: string;
  limit?: number;
  newerThanDays?: number;
}): Promise<SocialPost[]> {
  const limit = Math.max(1, Math.min(10, input.limit ?? 5));
  const days = Math.max(1, input.newerThanDays ?? 2);
  const url = profileUrl(input.platform, input.handle);
  const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const items =
    input.platform === "instagram"
      ? await runActor(input.token, "instagram", {
          directUrls: [url],
          resultsType: "posts",
          resultsLimit: limit,
          onlyPostsNewerThan: since,
          addParentData: false,
        })
      : await runActor(input.token, "facebook", {
          startUrls: [{ url }],
          resultsLimit: limit,
          maxItems: limit,
          onlyPostsNewerThan: since,
          minPostDate: since,
        });
  return items
    .map((item) => normalize(input.platform, item, input.author))
    .filter((post): post is SocialPost => Boolean(post))
    .filter((post) => !post.publishedAt || post.publishedAt.getTime() >= Date.now() - days * 86400_000)
    .slice(0, limit);
}

/** Tek gönderi linki (Telegram'dan atılan): sayfa kazıma başarısız olursa Apify ile. */
export async function fetchSinglePost(token: string, url: string): Promise<SocialPost | null> {
  const platform: ApifyPlatform = /instagram\.com/i.test(url) ? "instagram" : "facebook";
  const items =
    platform === "instagram"
      ? await runActor(token, "instagram", { directUrls: [url], resultsType: "posts", resultsLimit: 1 })
      : await runActor(token, "facebook", { startUrls: [{ url }], resultsLimit: 1, maxItems: 1 });
  const author = firstString(items[0]?.ownerFullName, items[0]?.ownerUsername, items[0]?.pageName, items[0]?.user) || "Hesap";
  return items.length ? normalize(platform, items[0], author) : null;
}
