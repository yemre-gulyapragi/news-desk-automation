import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { PrismaClient } from "@prisma/client";
import * as cheerio from "cheerio";
import sharp from "sharp";

const prisma = new PrismaClient();
const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");
const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  Accept: "text/html,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "tr-TR,tr;q=0.9",
};

function expand(url) {
  const list = [url];
  const uncropped = url.replace(/\/crop\/\d+x\d+\//i, "/");
  if (uncropped !== url) list.push(uncropped);
  if (/\.webp(\?|$)/i.test(url)) list.push(url.replace(/\.webp(\?|$)/i, ".jpg$1"));
  if (/\.jpe?g(\?|$)/i.test(url)) list.push(url.replace(/\.jpe?g(\?|$)/i, ".webp$1"));
  return [...new Set(list.filter(Boolean))];
}

function usable(url) {
  return (
    /^https?:\/\//i.test(url) &&
    !/\.svg(\?|$)/i.test(url) &&
    !/logo|icon|sprite|favicon|placeholder|1x1|pixel|banner|apple-touch/i.test(url) &&
    !/\/ads\/|\/advert\/|\/advertorial\//i.test(url) &&
    !/weather|gstatic\.com|maps\.google|doubleclick|gravatar|emoji|badge|widget/i.test(url) &&
    !/\/crop\/(?:[1-3]?\d{2})x(?:[1-3]?\d{2})\//i.test(url)
  );
}

function junkSource(asset) {
  const remote = asset.remoteUrl || "";
  const file = asset.path || "";
  return /weather|gstatic\.com|maps\.google|sunny\.png|placeholder/i.test(`${remote} ${file}`);
}

function score(url) {
  let n = 1;
  if (/uploads|media|haber|news|photo|orijinal|original/i.test(url)) n += 3;
  if (/\.jpe?g(\?|$)/i.test(url)) n += 2;
  if (/1200|1280|1440|1600|1920|2048|large|full|orig/i.test(url)) n += 2;
  if (/thumb|small|150x|200x|icon|logo/i.test(url)) n -= 5;
  return n;
}

async function pageImages(pageUrl) {
  const response = await fetch(pageUrl, { headers: HEADERS, redirect: "follow" });
  if (!response.ok) return [];
  const $ = cheerio.load(await response.text());
  const meta = [];
  const body = [];
  const push = (list, value) => {
    const text = String(value || "").trim();
    if (!text) return;
    try {
      list.push(new URL(text, pageUrl).href);
    } catch {
      // geçersiz
    }
  };
  push(meta, $('meta[property="og:image"]').attr("content"));
  push(meta, $('meta[property="og:image:url"]').attr("content"));
  push(meta, $('meta[name="twitter:image"]').attr("content"));
  $("article img, figure img, .entry-content img, .content img, img").each((_, el) => {
    push(body, $(el).attr("data-src") || $(el).attr("src"));
  });
  const rank = (list) => [...new Set(list.filter(usable).flatMap(expand))];
  return [...new Set([...rank(meta), ...rank(body).sort((a, b) => score(b) - score(a))])];
}

function sniff(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpeg";
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50) return "png";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    return "webp";
  }
  return "unknown";
}

async function downloadJpeg(imageUrl, referer) {
  const tries = [
    { ...HEADERS, Accept: "image/jpeg,image/png;q=0.8,*/*;q=0.1", Referer: referer },
    { ...HEADERS, Accept: "image/jpeg,image/png;q=0.8,*/*;q=0.1", Referer: new URL(imageUrl).origin + "/" },
    { ...HEADERS, Accept: "image/jpeg,image/png;q=0.8,*/*;q=0.1" },
  ];
  for (const headers of tries) {
    const response = await fetch(imageUrl, { headers, redirect: "follow" });
    if (!response.ok) continue;
    const raw = Buffer.from(await response.arrayBuffer());
    if (raw.length < 12000 || sniff(raw) === "unknown") continue;
    try {
      const pipeline = sharp(raw).rotate();
      const meta = await pipeline.metadata();
      if ((meta.width || 0) < 400 || (meta.height || 0) < 280) continue;
      return await sharp(raw).rotate().jpeg({ quality: 86 }).toBuffer();
    } catch {
      if (sniff(raw) === "jpeg") return raw;
    }
  }
  return null;
}

function keyboard(draftId, channelsRaw) {
  const selected = new Set(
    String(channelsRaw || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
  if (!selected.size) ["site", "instagram", "facebook", "x"].forEach((item) => selected.add(item));
  const channels = [
    { id: "site", label: "Site", code: "s" },
    { id: "instagram", label: "Instagram", code: "i" },
    { id: "facebook", label: "Facebook", code: "f" },
    { id: "x", label: "X", code: "x" },
  ];
  const toggles = channels.map((channel) => ({
    text: `${selected.has(channel.id) ? "✅" : "☐"} ${channel.label}`,
    callback_data: `ch:${draftId}:${channel.code}`,
  }));
  return {
    inline_keyboard: [
      toggles.slice(0, 2),
      toggles.slice(2, 4),
      [
        { text: "✅ Onayla ve yayınla", callback_data: `ok:${draftId}` },
        { text: "❌ Reddet", callback_data: `no:${draftId}` },
      ],
    ],
  };
}

async function notify(workspace, draft, jpeg) {
  const token = workspace.telegramBotToken.trim();
  const chatId = workspace.telegramChatId.trim();
  if (!token || !chatId) return false;
  const caption = `Onay bekliyor\n\n${draft.title.trim()}\n\n${draft.summary.trim().slice(0, 700)}\n\nKaynak: ${draft.sourceName}`.slice(
    0,
    1024,
  );
  const form = new FormData();
  form.append("chat_id", chatId);
  form.append("caption", caption);
  form.append("reply_markup", JSON.stringify(keyboard(draft.id, draft.channels)));
  form.append("photo", new Blob([jpeg], { type: "image/jpeg" }), "haber.jpg");
  const response = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: "POST", body: form });
  const data = await response.json().catch(() => ({}));
  return Boolean(data.ok);
}

async function main() {
  const drafts = await prisma.draft.findMany({
    where: {
      status: { in: ["pending", "edited", "ready"] },
      sourceUrl: { not: "" },
    },
    include: { assets: true, workspace: true },
    orderBy: { createdAt: "desc" },
    take: 40,
  });

  let saved = 0;
  let sent = 0;
  let removed = 0;
  for (const draft of drafts) {
    const junk = draft.assets.filter((item) => /Kaynak haberi/i.test(item.reason) && junkSource(item));
    if (junk.length) {
      await prisma.draftAsset.deleteMany({ where: { id: { in: junk.map((item) => item.id) } } });
      draft.assets = draft.assets.filter((item) => !junk.some((bad) => bad.id === item.id));
      removed += junk.length;
    }
    if (draft.assets.some((item) => /Kaynak haberi/i.test(item.reason))) continue;
    let jpeg = null;
    let remote = "";
    try {
      const candidates = await pageImages(draft.sourceUrl);
      for (const candidate of candidates.slice(0, 8)) {
        jpeg = await downloadJpeg(candidate, draft.sourceUrl);
        if (jpeg) {
          remote = candidate;
          break;
        }
      }
    } catch {
      console.log("fail", draft.id, draft.title.slice(0, 60));
      continue;
    }
    if (!jpeg) {
      console.log("none", draft.id, draft.title.slice(0, 60));
      continue;
    }
    await mkdir(UPLOAD_DIR, { recursive: true });
    const filename = `${draft.id}-${Date.now()}-kaynak.jpg`;
    await writeFile(path.join(UPLOAD_DIR, filename), jpeg);
    await prisma.draftAsset.create({
      data: {
        draftId: draft.id,
        path: `/uploads/${filename}`,
        kind: "upload",
        reason: "Kaynak haberi",
        remoteUrl: remote,
      },
    });
    saved += 1;
    console.log("saved", draft.id, remote);
    if (draft.status === "pending" || draft.status === "edited") {
      const ok = await notify(draft.workspace, draft, jpeg);
      if (ok) sent += 1;
    }
  }
  console.log(JSON.stringify({ checked: drafts.length, removed, saved, sent }));
}

await main()
  .catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
