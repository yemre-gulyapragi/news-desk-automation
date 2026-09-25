import { access, mkdir, writeFile } from "fs/promises";
import path from "path";
import sharp from "sharp";

const BRAND_DIR = path.join(process.cwd(), "public", "brand");

export type Box = { left: number; top: number; width: number; height: number };

export const FEED_SIZE = { width: 1080, height: 1350 };
export const STORY_SIZE = { width: 1080, height: 1920 };

/** Chatten gelen gönderi / hikaye şablonunun damalı penceresi. */
export const FEED_PHOTO: Box = { left: 50, top: 216, width: 1030, height: 1000 };
export const FEED_TITLE: Box = { left: 48, top: 1180, width: 984, height: 160 };
export const STORY_PHOTO: Box = { left: 70, top: 341, width: 1010, height: 1340 };
export const STORY_TITLE: Box = { left: 48, top: 1635, width: 984, height: 275 };

function escapeXml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function estimateWidth(text: string, fontSize: number) {
  let width = 0;
  for (const ch of text) {
    if (ch === " ") width += 0.33;
    else if (/[mwMWÖĞÜŞİ]/.test(ch)) width += 0.78;
    else if (/[ilIı.,'’]/.test(ch)) width += 0.3;
    else width += 0.58;
  }
  return width * fontSize;
}

function wrapByWidth(title: string, maxWidth: number, fontSize: number, maxLines: number) {
  const words = title.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (current && estimateWidth(next, fontSize) > maxWidth) {
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    } else {
      current = next;
    }
  }
  if (lines.length < maxLines && current) lines.push(current);
  const used = lines.join(" ");
  const leftover = words.join(" ").slice(used.length).trim();
  if (leftover && lines.length) {
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = last.length > 4 ? `${last.replace(/[.,;:]$/, "")}…` : last;
  }
  return lines;
}

function wrapTitle(title: string, maxChars: number, maxLines: number) {
  const words = title.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars && current) {
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    } else {
      current = next;
    }
  }
  if (lines.length < maxLines && current) lines.push(current);
  const used = lines.join(" ");
  const leftover = words.join(" ").slice(used.length).trim();
  if (leftover && lines.length) {
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = last.length > 4 ? `${last.replace(/[.,;:]$/, "")}…` : last;
  }
  return lines;
}

function fitTitle(title: string, box: Box, maxLines: number, preferredSize: number) {
  const maxWidth = box.width - 24;
  for (let font = preferredSize; font >= 40; font -= 2) {
    const lines = wrapByWidth(title, maxWidth, font, maxLines);
    const lineH = Math.round(font * 1.22);
    if (lines.length * lineH <= box.height - 12) return { lines, font, lineH };
  }
  const font = 40;
  return { lines: wrapByWidth(title, maxWidth, font, maxLines), font, lineH: Math.round(font * 1.22) };
}

function titleSvg(box: Box, title: string, maxChars: number, maxLines: number, fontSize: number) {
  const fitted = fontSize >= 48
    ? fitTitle(title, box, maxLines, fontSize)
    : {
        lines: wrapTitle(title, maxChars, maxLines),
        font: fontSize,
        lineH: Math.round(fontSize * 1.18),
      };
  const blockH = fitted.lines.length * fitted.lineH;
  const startY = Math.round(box.height / 2 - blockH / 2 + fitted.font * 0.78);
  const texts = fitted.lines
    .map((line, i) => {
      const y = startY + i * fitted.lineH;
      return `<text x="${Math.round(box.width / 2)}" y="${y}" text-anchor="middle" fill="#ffffff" font-size="${fitted.font}" font-weight="700" font-family="Arial, 'Segoe UI', 'DejaVu Sans', sans-serif">${escapeXml(line).replace(/ /g, "\u00A0")}</text>`;
    })
    .join("");
  return Buffer.from(
    `<svg width="${box.width}" height="${box.height}" xmlns="http://www.w3.org/2000/svg">${texts}</svg>`,
  );
}

function isBurgundy(r: number, g: number, b: number) {
  return r > 60 && r < 180 && g < 80 && b < 90 && r - g > 25;
}

function isCheckerLike(r: number, g: number, b: number) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const avg = (r + g + b) / 3;
  return max - min < 28 && avg > 140 && avg < 245;
}

async function buildChrome(
  source: string,
  size: { width: number; height: number },
  photo: Box,
) {
  const { data, info } = await sharp(source)
    .resize(size.width, size.height, { fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const right = Math.min(w, photo.left + photo.width);
  const bottom = Math.min(h, photo.top + photo.height);
  for (let y = photo.top; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const inWindow = x >= photo.left && x < right && y < bottom;
      if (inWindow && !isBurgundy(r, g, b)) {
        data[i + 3] = 0;
        continue;
      }
      if (!inWindow && isCheckerLike(r, g, b)) {
        data[i] = 99;
        data[i + 1] = 12;
        data[i + 2] = 21;
        data[i + 3] = 255;
      }
    }
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png()
    .toBuffer();
}

let templatesReady: Promise<void> | null = null;

export async function ensureBrandTemplates() {
  if (!templatesReady) {
    templatesReady = (async () => {
      await mkdir(BRAND_DIR, { recursive: true });
      const jobs = [
        {
          source: path.join(BRAND_DIR, "_incoming-frame.jpg"),
          dest: path.join(BRAND_DIR, "frame-feed.png"),
          size: FEED_SIZE,
          photo: FEED_PHOTO,
        },
        {
          source: path.join(BRAND_DIR, "_incoming-story.jpg"),
          dest: path.join(BRAND_DIR, "frame-story.png"),
          size: STORY_SIZE,
          photo: STORY_PHOTO,
        },
      ];
      for (const job of jobs) {
        try {
          await access(job.source);
          await writeFile(job.dest, await buildChrome(job.source, job.size, job.photo));
        } catch {
          // şablon yoksa eski dosya kalsın
        }
      }
    })().catch(() => undefined);
  }
  await templatesReady;
}

async function loadTemplate(name: string) {
  await ensureBrandTemplates();
  const file = path.join(BRAND_DIR, name);
  try {
    await access(file);
    return sharp(file);
  } catch {
    return null;
  }
}

async function composeFrame(input: {
  photo: Buffer;
  title: string;
  size: { width: number; height: number };
  photoBox: Box;
  titleBox: Box;
  templateName: string;
  maxChars: number;
  maxLines: number;
  fontSize: number;
}) {
  const photo = await sharp(input.photo)
    .rotate()
    .resize(input.photoBox.width, input.photoBox.height, {
      fit: "contain",
      position: "centre",
      background: { r: 0, g: 0, b: 0 },
    })
    .jpeg({ quality: 88 })
    .toBuffer();

  const layers: { input: Buffer; left: number; top: number }[] = [
    { input: photo, left: input.photoBox.left, top: input.photoBox.top },
  ];

  const template = await loadTemplate(input.templateName);
  if (template) {
    layers.push({ input: await template.png().toBuffer(), left: 0, top: 0 });
  }

  layers.push({
    input: titleSvg(input.titleBox, input.title, input.maxChars, input.maxLines, input.fontSize),
    left: input.titleBox.left,
    top: input.titleBox.top,
  });

  return sharp({
    create: {
      width: input.size.width,
      height: input.size.height,
      channels: 3,
      background: { r: 0, g: 0, b: 0 },
    },
  })
    .composite(layers)
    .jpeg({ quality: 88 })
    .toBuffer();
}

export async function composeFeedFrame(photo: Buffer, title: string) {
  return composeFrame({
    photo,
    title,
    size: FEED_SIZE,
    photoBox: FEED_PHOTO,
    titleBox: FEED_TITLE,
    templateName: "frame-feed.png",
    maxChars: 28,
    maxLines: 3,
    fontSize: 42,
  });
}

export async function composeStoryFrame(photo: Buffer, title: string) {
  return composeFrame({
    photo,
    title,
    size: STORY_SIZE,
    photoBox: STORY_PHOTO,
    titleBox: STORY_TITLE,
    templateName: "frame-story.png",
    maxChars: 22,
    maxLines: 4,
    fontSize: 58,
  });
}

export async function buildFrameOverlay(kind: "feed" | "story", title: string) {
  const size = kind === "feed" ? FEED_SIZE : STORY_SIZE;
  const titleBox = kind === "feed" ? FEED_TITLE : STORY_TITLE;
  const templateName = kind === "feed" ? "frame-feed.png" : "frame-story.png";
  const template = await loadTemplate(templateName);
  const chrome = template
    ? await template.png().toBuffer()
    : await sharp({
        create: {
          width: size.width,
          height: size.height,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .png()
        .toBuffer();
  return sharp(chrome)
    .composite([
      {
        input: titleSvg(
          titleBox,
          title,
          kind === "feed" ? 28 : 22,
          kind === "feed" ? 3 : 4,
          kind === "feed" ? 42 : 58,
        ),
        left: titleBox.left,
        top: titleBox.top,
      },
    ])
    .png()
    .toBuffer();
}

export function frameLayout(kind: "feed" | "story") {
  return kind === "feed"
    ? { size: FEED_SIZE, photo: FEED_PHOTO, title: FEED_TITLE }
    : { size: STORY_SIZE, photo: STORY_PHOTO, title: STORY_TITLE };
}

/** Bu tarihten önceki taslaklar eski çerçeveyle kalır. */
export const NEW_FRAME_SINCE = new Date("2026-09-19T12:36:00.000Z");

export function usesNewFrameFormat(createdAt?: Date | string | null) {
  if (!createdAt) return true;
  return new Date(createdAt).getTime() >= NEW_FRAME_SINCE.getTime();
}

export async function saveFramedJpeg(relName: string, buffer: Buffer) {
  const dir = path.join(process.cwd(), "public", "uploads");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, relName), buffer);
  return `/uploads/${relName}`;
}
