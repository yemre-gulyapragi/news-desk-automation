import * as cheerio from "cheerio";

export const FETCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  Accept: "text/html,application/xml,application/rss+xml,application/json;q=0.9,*/*;q=0.8",
  "Accept-Language": "tr-TR,tr;q=0.9",
};

export async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { headers: FETCH_HEADERS, redirect: "follow" });
  if (!response.ok) {
    throw new Error(`Kaynak okunamadı (${response.status}): ${url}`);
  }
  return response.text();
}

export function extractArticle(html: string, fallbackTitle = ""): { title: string; content: string } {
  const $ = cheerio.load(html);
  $("script, style, nav, footer, aside, noscript, iframe, form").remove();

  const title =
    $('meta[property="og:title"]').attr("content")?.trim() ||
    $("h1").first().text().trim() ||
    $("title").text().trim() ||
    fallbackTitle;

  const junk =
    /whatsapp|gündemi bbc|abonelik|çerez|cookie|privacy|reklam|newsletter|kaynak,\s|getty images|tıklayın/i;
  const nodes = $("article p, [itemprop='articleBody'] p, main p, .content p, p");
  const paragraphs = nodes
    .toArray()
    .map((el) => $(el).text().replace(/\s+/g, " ").trim())
    .filter((text) => text.length > 60 && !junk.test(text));

  const unique = [...new Set(paragraphs)].slice(0, 24);
  const content = unique.join("\n\n");

  return {
    title: title || fallbackTitle || "Başlıksız",
    content: content || $("body").text().replace(/\s+/g, " ").trim().slice(0, 4000),
  };
}

/** Haber sayfasının yayın tarihi (meta / time etiketi); yoksa null. */
export function extractPublishedAt(html: string): Date | null {
  const $ = cheerio.load(html);
  const candidates = [
    $('meta[property="article:published_time"]').attr("content"),
    $('meta[name="pubdate"]').attr("content"),
    $('meta[name="date"]').attr("content"),
    $('meta[itemprop="datePublished"]').attr("content"),
    $("time[datetime]").first().attr("datetime"),
  ];
  for (const raw of candidates) {
    const value = (raw || "").trim();
    if (!value) continue;
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}

/**
 * RSS'i olmayan sitelerde haber listesi sayfasından haber linklerini çıkarır.
 * pattern verilirse yalnızca ona uyan linkler; yoksa aynı alan adında, en az iki tireli, liste sayfası olmayan linkler.
 */
export function extractListLinks(html: string, pageUrl: string, pattern = "", limit = 12): string[] {
  const $ = cheerio.load(html);
  const host = (() => {
    try {
      return new URL(pageUrl).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  })();
  let regex: RegExp | null = null;
  if (pattern.trim()) {
    try {
      regex = new RegExp(pattern.trim(), "i");
    } catch {
      regex = null;
    }
  }
  const seen = new Set<string>();
  const links: string[] = [];
  $("a[href]").each((_, el) => {
    const href = absolutize($(el).attr("href"), pageUrl);
    if (!href || seen.has(href)) return;
    let parsed: URL;
    try {
      parsed = new URL(href);
    } catch {
      return;
    }
    if (parsed.hostname.replace(/^www\./, "") !== host) return;
    if (parsed.href.replace(/\/$/, "") === pageUrl.replace(/\/$/, "")) return;
    if (/\.(jpe?g|png|gif|webp|pdf|mp4)(\?|$)/i.test(parsed.pathname)) return;
    if (regex) {
      if (!regex.test(parsed.href)) return;
    } else {
      const slug = parsed.pathname.split("/").filter(Boolean).pop() || "";
      if (!/^[a-z0-9-]+$/i.test(slug) || (slug.match(/-/g) || []).length < 2) return;
      if (/kategori|category|etiket|tag|sayfa|page|arama|search/i.test(parsed.pathname)) return;
    }
    seen.add(href);
    links.push(parsed.href);
  });
  return links.slice(0, limit);
}

function absolutize(raw: string | undefined, pageUrl: string) {
  const value = (raw || "").trim();
  if (!value) return "";
  try {
    return new URL(value, pageUrl).href;
  } catch {
    return "";
  }
}

export function isUsableSourceImage(url: string) {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (/\.svg(\?|$)/i.test(url)) return false;
  if (/logo|icon|sprite|favicon|placeholder|1x1|pixel|apple-touch/i.test(url)) return false;
  if (/\/ads\/|\/advert\/|\/advertorial\//i.test(url)) return false;
  if (/weather|gstatic\.com|maps\.google|doubleclick|gravatar|emoji|badge|widget/i.test(url)) return false;
  if (/\/crop\/(?:[1-3]?\d{2})x(?:[1-3]?\d{2})\//i.test(url)) return false;
  return true;
}

function imageScore(url: string) {
  let score = 1;
  if (/uploads|media|haber|news|photo|orijinal|original/i.test(url)) score += 3;
  if (/\.jpe?g(\?|$)/i.test(url)) score += 2;
  if (/\.webp(\?|$)/i.test(url)) score += 1;
  if (/1200|1280|1440|1600|1920|2048|large|full|orig/i.test(url)) score += 2;
  if (/thumb|small|150x|200x|icon|logo/i.test(url)) score -= 5;
  return score;
}

function fromSrcset(raw: string | undefined, pageUrl: string) {
  const parts = (raw || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [src, size] = item.split(/\s+/);
      const width = Number((size || "").replace(/[^\d]/g, "")) || 0;
      return { url: absolutize(src, pageUrl), width };
    })
    .filter((item) => item.url);
  parts.sort((a, b) => b.width - a.width);
  return parts[0]?.url || "";
}

function imgCandidate($: ReturnType<typeof cheerio.load>, el: any, pageUrl: string) {
  const node = $(el);
  return (
    fromSrcset(node.attr("srcset") || node.attr("data-srcset"), pageUrl) ||
    absolutize(node.attr("data-src") || node.attr("data-lazy-src") || node.attr("data-original") || node.attr("src"), pageUrl)
  );
}

export function expandImageCandidates(url: string) {
  const list = [url];
  const uncropped = url.replace(/\/crop\/\d+x\d+\//i, "/");
  if (uncropped !== url) list.push(uncropped);
  if (/\.webp(\?|$)/i.test(url)) list.push(url.replace(/\.webp(\?|$)/i, ".jpg$1"));
  if (/\.jpe?g(\?|$)/i.test(url)) list.push(url.replace(/\.jpe?g(\?|$)/i, ".webp$1"));
  return [...new Set(list.filter(Boolean))];
}

export function extractArticleImages(html: string, pageUrl: string): string[] {
  const $ = cheerio.load(html);
  const meta: string[] = [];
  const body: string[] = [];
  const push = (list: string[], value?: string) => {
    const url = absolutize(value, pageUrl);
    if (url) list.push(url);
  };

  push(meta, $('meta[property="og:image"]').attr("content"));
  push(meta, $('meta[property="og:image:url"]').attr("content"));
  push(meta, $('meta[property="og:image:secure_url"]').attr("content"));
  push(meta, $('meta[name="twitter:image"]').attr("content"));
  push(meta, $('meta[name="twitter:image:src"]').attr("content"));
  push(meta, $('link[rel="image_src"]').attr("href"));
  push(meta, $('[itemprop="image"]').attr("content") || $('[itemprop="image"]').attr("src"));
  $("script[type='application/ld+json']").each((_, el) => {
    const text = $(el).contents().text();
    if (!text.trim()) return;
    try {
      const json = JSON.parse(text) as { image?: unknown };
      const images = json.image;
      if (typeof images === "string") push(meta, images);
      else if (Array.isArray(images)) {
        for (const item of images) {
          if (typeof item === "string") push(meta, item);
          else if (item && typeof item === "object" && "url" in item) push(meta, String((item as { url?: string }).url || ""));
        }
      } else if (images && typeof images === "object" && "url" in images) {
        push(meta, String((images as { url?: string }).url || ""));
      }
    } catch {
      // bozuk JSON-LD
    }
  });

  $("article img, .news-image img, .haber-resim img, figure img, .entry-content img, .content img, .detay img, img").each((_, el) => {
    const url = imgCandidate($, el, pageUrl);
    if (url) body.push(url);
  });

  const ranked = (list: string[]) =>
    [...new Set(list.map((item) => item.trim()).filter(Boolean))]
      .filter(isUsableSourceImage)
      .flatMap(expandImageCandidates);
  return [...new Set([...ranked(meta), ...ranked(body).sort((a, b) => imageScore(b) - imageScore(a))])];
}

export function extractArticleImage(html: string, pageUrl: string): string {
  return extractArticleImages(html, pageUrl)[0] || "";
}

const BLOCKED_VIDEO_HOST =
  /vimeo\.com|dailymotion\.com|dai\.ly|tiktok\.com|twitter\.com|x\.com\/|facebook\.com|fb\.watch|instagram\.com|twitch\.tv/i;

const YOUTUBE_HOST = /youtube\.com|youtu\.be/i;

export function isYoutubeUrl(url: string) {
  return Boolean(url) && YOUTUBE_HOST.test(url);
}

export function youtubeWatchUrl(raw: string) {
  const value = (raw || "").trim();
  if (!value || !YOUTUBE_HOST.test(value)) return "";
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.replace(/^www\./i, "");
    if (host === "youtu.be") {
      const id = parsed.pathname.split("/").filter(Boolean)[0] || "";
      return /^[\w-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : "";
    }
    const fromQuery = parsed.searchParams.get("v") || "";
    if (/^[\w-]{11}$/.test(fromQuery)) return `https://www.youtube.com/watch?v=${fromQuery}`;
    const embed = parsed.pathname.match(/\/(?:embed|shorts|live|v)\/([\w-]{11})/i)?.[1] || "";
    return embed ? `https://www.youtube.com/watch?v=${embed}` : "";
  } catch {
    const id = value.match(/(?:youtu\.be\/|v=|\/embed\/|\/shorts\/)([\w-]{11})/i)?.[1] || "";
    return id ? `https://www.youtube.com/watch?v=${id}` : "";
  }
}

export function isUsableSourceVideo(url: string) {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (isYoutubeUrl(url) || BLOCKED_VIDEO_HOST.test(url)) return false;
  if (/\.(m3u8|mpd)(\?|$)/i.test(url)) return false;
  if (/\.(mp4|m4v|mov)(\?|$)/i.test(url)) return true;
  return /\/(?:video|videos|media|mp4|wowza|vod)\//i.test(url);
}

function videoScore(url: string) {
  let score = 1;
  if (/\.mp4(\?|$)/i.test(url)) score += 6;
  if (/\.m4v(\?|$)/i.test(url)) score += 4;
  if (/\.mov(\?|$)/i.test(url)) score += 3;
  if (/cdn|video|media|mp4/i.test(url)) score += 1;
  return score;
}

function collectJsonVideos(node: unknown, acc: string[]) {
  if (!node) return;
  if (typeof node === "string") {
    if (/^https?:\/\//i.test(node) && (/\.(mp4|m4v|mov)(\?|$)/i.test(node) || /\/(?:video|videos|media|mp4|wowza|vod)\//i.test(node))) {
      acc.push(node);
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectJsonVideos(item, acc);
    return;
  }
  if (typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  const type = String(obj["@type"] || obj.type || "");
  if (/VideoObject|video/i.test(type)) {
    for (const key of ["contentUrl", "url", "embedUrl", "file", "src", "mp4"]) {
      if (typeof obj[key] === "string") acc.push(obj[key]);
    }
  }
  for (const key of ["file", "src", "contentUrl", "videoUrl", "mp4", "hdurl", "sdurl", "source"]) {
    if (typeof obj[key] === "string" && /^https?:\/\//i.test(obj[key])) acc.push(obj[key]);
  }
  for (const value of Object.values(obj)) collectJsonVideos(value, acc);
}

function collectPlayerVideos(html: string, pageUrl: string, acc: string[]) {
  const patterns = [
    /(?:file|src|contentUrl|videoUrl|mp4|hdurl|sdurl)\s*[:=]\s*["'](https?:\/\/[^"']+)["']/gi,
    /["']file["']\s*:\s*["'](https?:\/\/[^"']+)["']/gi,
    /sources?\s*:\s*\[\s*\{[^}]*["']file["']\s*:\s*["'](https?:\/\/[^"']+)["']/gi,
  ];
  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) {
      const url = absolutize(match[1], pageUrl);
      if (url) acc.push(url);
    }
  }
}

export function extractArticleVideo(html: string, pageUrl: string): string {
  const $ = cheerio.load(html);
  const raw: string[] = [];
  const push = (value?: string) => {
    const url = absolutize(value, pageUrl);
    if (url) raw.push(url);
  };

  push($('meta[property="og:video"]').attr("content"));
  push($('meta[property="og:video:url"]').attr("content"));
  push($('meta[property="og:video:secure_url"]').attr("content"));
  push($('meta[name="twitter:player:stream"]').attr("content"));
  $("video source, video").each((_, el) => {
    push($(el).attr("src"));
    push($(el).attr("data-src"));
  });
  $("[data-video], [data-video-src], [data-video-url], [data-stream], [data-file], [data-mp4], [data-src]").each((_, el) => {
    push($(el).attr("data-video"));
    push($(el).attr("data-video-src"));
    push($(el).attr("data-video-url"));
    push($(el).attr("data-stream"));
    push($(el).attr("data-file"));
    push($(el).attr("data-mp4"));
    if ($(el).is("video, source, [data-video], [data-mp4]")) push($(el).attr("data-src"));
  });

  $("script[type='application/ld+json']").each((_, el) => {
    const text = $(el).contents().text();
    if (!text.trim()) return;
    try {
      collectJsonVideos(JSON.parse(text), raw);
    } catch {
      // bozuk JSON-LD
    }
  });

  $("script:not([type]), script[type='text/javascript'], script[type='application/javascript']").each((_, el) => {
    const text = $(el).contents().text();
    if (!text.trim()) return;
    collectPlayerVideos(text, pageUrl, raw);
    try {
      const jsonMatch = text.match(/\{[\s\S]{20,8000}\}/);
      if (jsonMatch) collectJsonVideos(JSON.parse(jsonMatch[0]), raw);
    } catch {
      // oyuncu JSON'u değil
    }
  });

  collectPlayerVideos(html, pageUrl, raw);
  const fromText = html.match(/https?:\/\/[^"'<\s]+?\.(?:mp4|m4v|mov)(?:\?[^"'<\s]*)?/gi) || [];
  raw.push(...fromText);

  const unique = [...new Set(raw.map((item) => item.trim()).filter(Boolean))];
  const usable = unique.filter(isUsableSourceVideo).sort((a, b) => videoScore(b) - videoScore(a));
  return usable[0] || "";
}

export function extractYoutubeUrl(html: string, pageUrl = "") {
  const $ = cheerio.load(html);
  const raw: string[] = [];
  const push = (value?: string) => {
    const watch = youtubeWatchUrl(absolutize(value, pageUrl) || value || "");
    if (watch) raw.push(watch);
  };

  push(pageUrl);
  push($('meta[property="og:video"]').attr("content"));
  push($('meta[property="og:video:url"]').attr("content"));
  push($('meta[property="og:video:secure_url"]').attr("content"));
  push($('link[rel="canonical"]').attr("href"));
  $("iframe, embed, source, video, [data-src], [data-video], [data-youtube], [data-yt]").each((_, el) => {
    push($(el).attr("src"));
    push($(el).attr("data-src"));
    push($(el).attr("data-video"));
    push($(el).attr("data-youtube"));
    push($(el).attr("data-yt"));
  });
  const fromText = html.match(/https?:\/\/(?:www\.)?(?:youtube\.com\/[^\s"'<>]+|youtu\.be\/[\w-]{11})/gi) || [];
  for (const item of fromText) push(item);

  return [...new Set(raw)][0] || "";
}

export async function findSourceVideo(pageUrl: string, rssVideo = "") {
  if (isUsableSourceVideo(rssVideo)) return rssVideo;
  const rssYoutube = youtubeWatchUrl(rssVideo);
  if (rssYoutube) return rssYoutube;
  const pageYoutube = youtubeWatchUrl(pageUrl);
  if (pageYoutube) return pageYoutube;
  if (!/^https?:\/\//i.test(pageUrl)) return "";
  try {
    const html = await fetchText(pageUrl);
    return extractArticleVideo(html, pageUrl) || extractYoutubeUrl(html, pageUrl);
  } catch {
    return youtubeWatchUrl(pageUrl);
  }
}

export async function findSourceImages(pageUrl: string, rssImage = "") {
  const found: string[] = [];
  if (isUsableSourceImage(rssImage)) found.push(rssImage);
  if (!/^https?:\/\//i.test(pageUrl)) return found;
  try {
    const html = await fetchText(pageUrl);
    found.push(...extractArticleImages(html, pageUrl));
  } catch {
    // sayfa kapalı
  }
  return [...new Set(found.flatMap(expandImageCandidates))];
}

export async function findSourceImage(pageUrl: string, rssImage = "") {
  return (await findSourceImages(pageUrl, rssImage))[0] || "";
}

export function formatSourceDate(date: Date | null): string {
  const value = date ?? new Date();
  return value.toLocaleString("tr-TR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
