import { extractArticle, FETCH_HEADERS } from "@/lib/extract";
import { isSocialProfileUrl, socialPlatformOf } from "@/lib/social-url";
import * as cheerio from "cheerio";

export { isSocialPostUrl, isSocialProfileUrl, socialPlatformOf } from "@/lib/social-url";

const BROWSER_HEADERS = {
  ...FETCH_HEADERS,
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "tr-TR,tr;q=0.9,en;q=0.8",
};

function stripHtml(html: string) {
  return cheerio.load(html)("body").text().replace(/\s+/g, " ").trim();
}

function decodeJsonString(value: string) {
  try {
    return JSON.parse(`"${value}"`) as string;
  } catch {
    return value.replace(/\\n/g, "\n").replace(/\\"/g, '"');
  }
}

async function fetchHtml(url: string) {
  const response = await fetch(url, { headers: BROWSER_HEADERS, redirect: "follow" });
  if (!response.ok) {
    throw new Error(`Sayfa okunamadı (${response.status})`);
  }
  return response.text();
}

async function extractX(url: string) {
  const endpoint = `https://publish.twitter.com/oembed?omit_script=true&url=${encodeURIComponent(url)}`;
  const response = await fetch(endpoint, { headers: BROWSER_HEADERS });
  if (!response.ok) {
    throw new Error("X gönderisi okunamadı. Açık gönderi linki olmalı.");
  }
  const data = (await response.json()) as { html?: string; author_name?: string };
  const $ = cheerio.load(data.html || "");
  const content = $("p").text().trim() || stripHtml(data.html || "");
  if (content.length < 8) {
    throw new Error("X gönderisinde metin yok.");
  }
  return {
    title: content.slice(0, 90),
    content,
    url,
  };
}

async function extractInstagram(url: string) {
  const code = url.match(/instagram\.com\/(?:p|reel|tv)\/([^/?#]+)/i)?.[1];
  if (!code) {
    throw new Error("Instagram için /p/ veya /reel/ gönderi linki gerekir. Profil olmaz.");
  }

  const token = process.env.META_OEMBED_TOKEN?.trim();
  if (token) {
    const oembed = await fetch(
      `https://graph.facebook.com/v21.0/instagram_oembed?url=${encodeURIComponent(url)}&access_token=${token}`,
    );
    if (oembed.ok) {
      const data = (await oembed.json()) as { title?: string; author_name?: string };
      const content = (data.title || "").trim();
      if (content.length >= 8) {
        return { title: content.slice(0, 90), content, url };
      }
    }
  }

  const embedHtml = await fetchHtml(`https://www.instagram.com/p/${code}/embed/captioned/`);
  const $ = cheerio.load(embedHtml);
  const caption =
    $(".Caption").text().replace(/\s+/g, " ").trim() ||
    $('meta[property="og:description"]').attr("content")?.trim() ||
    "";
  const jsonCaption = embedHtml.match(/"caption"\s*:\s*"((?:\\.|[^"\\])*)"/i)?.[1];
  const content = caption || (jsonCaption ? decodeJsonString(jsonCaption) : "");
  const title =
    $('meta[property="og:title"]').attr("content")?.trim() ||
    content.split(/[.!?]/)[0]?.slice(0, 90) ||
    "Instagram gönderisi";

  if (content.length < 8) {
    throw new Error(
      "Instagram gönderi metni alınamadı. Gönderi açık olmalı; profil veya giriş duvarı olmaz.",
    );
  }
  return { title, content, url };
}

async function extractFacebook(url: string) {
  if (isSocialProfileUrl(url)) {
    throw new Error("Facebook sayfa/profil akışı alınamaz. Tek gönderi linki yapıştır.");
  }

  const token = process.env.META_OEMBED_TOKEN?.trim();
  if (token) {
    const oembed = await fetch(
      `https://graph.facebook.com/v21.0/oembed_post?url=${encodeURIComponent(url)}&access_token=${token}`,
    );
    if (oembed.ok) {
      const data = (await oembed.json()) as { html?: string; title?: string; author_name?: string };
      const content = stripHtml(data.html || "") || (data.title || "").trim();
      if (content.length >= 8) {
        return { title: (data.title || content).slice(0, 90), content, url };
      }
    }
  }

  const plugin = `https://www.facebook.com/plugins/post.php?href=${encodeURIComponent(url)}&show_text=true&width=500`;
  const html = await fetchHtml(plugin);
  const $ = cheerio.load(html);
  const content =
    $('[data-testid="post_message"]').text().replace(/\s+/g, " ").trim() ||
    $('meta[property="og:description"]').attr("content")?.trim() ||
    $("p").first().text().replace(/\s+/g, " ").trim();
  const title = $('meta[property="og:title"]').attr("content")?.trim() || content.slice(0, 90);

  if (content.length < 8) {
    throw new Error(
      "Facebook gönderi metni alınamadı. Açık /posts/ veya /photos/ linki kullan.",
    );
  }
  return { title: title || "Facebook gönderisi", content, url };
}

export async function extractSocialOrWeb(url: string, fallbackTitle = "") {
  if (isSocialProfileUrl(url)) {
    throw new Error("Instagram/Facebook/X profilinden akış alınamaz. Tek gönderi linki veya RSS kullan.");
  }

  const platform = socialPlatformOf(url);
  if (platform === "x") return extractX(url);
  if (platform === "instagram") return extractInstagram(url);
  if (platform === "facebook") return extractFacebook(url);

  const html = await fetchHtml(url);
  const $ = cheerio.load(html);
  const ogTitle = $('meta[property="og:title"]').attr("content")?.trim() || "";
  const ogDesc =
    $('meta[property="og:description"]').attr("content")?.trim() ||
    $('meta[name="description"]').attr("content")?.trim() ||
    "";
  const article = extractArticle(html, ogTitle || fallbackTitle);
  const title = article.title || ogTitle || fallbackTitle || "Başlıksız";
  const content =
    article.content.length > 180 ? article.content : [ogDesc, article.content].filter(Boolean).join("\n\n");

  if (/log ?in|giriş yap|content isn't available/i.test(title) && content.length < 80) {
    throw new Error("Bu sayfa giriş duvarı. Gönderi linki veya RSS kullan.");
  }

  return { title, content: content || ogDesc || title, url };
}
