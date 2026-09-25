import { deflateSync } from "zlib";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/db";
import { expandImageCandidates, findSourceImages } from "@/lib/extract";
import { findFreeImage, suggestImageQueries } from "@/lib/image-search";
import { jpegFromPath } from "@/lib/jpeg";
import { isVideoAsset, pickSourceVideo } from "@/lib/video";
import { getAiRuntime } from "@/lib/workspace";
import type { AiRuntime } from "@/lib/workspace";

export { isVideoAsset } from "@/lib/video";

export type ImagePick = {
  path: string;
  kind: "person_alt" | "topic" | "ai" | "upload";
  reason: string;
  remoteUrl: string;
};

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");

async function ensureUploadDir() {
  await mkdir(UPLOAD_DIR, { recursive: true });
}

function publicPath(filename: string) {
  return `/uploads/${filename}`;
}

async function saveBuffer(filename: string, buffer: Buffer) {
  await ensureUploadDir();
  await writeFile(path.join(UPLOAD_DIR, filename), buffer);
  return publicPath(filename);
}

async function downloadToUploads(url: string, filename: string, referer = ""): Promise<string | null> {
  try {
    const jpeg = await jpegFromPath(url, referer || url);
    if (!jpeg) return null;
    const named = filename.replace(/\.[^.]+$/, ".jpg");
    return saveBuffer(named, jpeg);
  } catch {
    return null;
  }
}

function crc32(buffer: Buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let j = 0; j < 8; j += 1) {
      const bit = crc & 1;
      crc = (crc >>> 1) ^ (bit ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4);
  const crcBuf = Buffer.concat([header.subarray(4), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(crcBuf), 0);
  return Buffer.concat([header, data, tail]);
}

function pngPlaceholder() {
  const width = 1080;
  const height = 1080;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    const stripe = y >= 500 && y < 580;
    for (let x = 0; x < width; x += 1) {
      const i = row + 1 + x * 3;
      if (stripe) {
        raw[i] = 212;
        raw[i + 1] = 160;
        raw[i + 2] = 23;
      } else {
        raw[i] = 28;
        raw[i + 1] = 36;
        raw[i + 2] = 48;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

type ImageInput = {
  draftId: string;
  personName: string;
  topicHint: string;
  title: string;
  summary?: string;
  settings: AiRuntime;
  sourceUrl?: string;
  sourceImageUrl?: string;
};

function isSvg(pathValue: string) {
  return /\.svg(\?|$)/i.test(pathValue);
}

export function isSourceAsset(item: { reason: string; path: string; kind?: string }) {
  return /Kaynak haberi/i.test(item.reason) && !isSvg(item.path) && !isVideoAsset(item);
}

export function isSocialPhotoAsset(item: { reason: string; path: string; kind?: string }) {
  if (isVideoAsset(item) || isSvg(item.path)) return false;
  return /Kaynak haberi|Görseli sen yükledin/i.test(item.reason);
}

export function isPlaceholderAsset(item: { reason: string; remoteUrl?: string | null; path: string }) {
  return /kapak üretildi/i.test(item.reason);
}

export function isTopicAsset(item: { reason: string; kind?: string; path: string }) {
  if (isSvg(item.path) || isVideoAsset(item) || /Kaynak haberi|Ornek çerçeve|Ornek hikaye|Ornek video/i.test(item.reason)) {
    return false;
  }
  return true;
}

async function savePick(draftId: string, image: ImagePick) {
  await prisma.draftAsset.create({
    data: {
      draftId,
      path: image.path,
      kind: image.kind,
      reason: image.reason,
      remoteUrl: image.remoteUrl,
    },
  });
}

export async function pickSourceImage(input: ImageInput): Promise<ImagePick | null> {
  const stamp = `${input.draftId}-${Date.now()}`;
  const found = [
    ...(input.sourceImageUrl ? expandImageCandidates(input.sourceImageUrl) : []),
    ...(input.sourceUrl ? await findSourceImages(input.sourceUrl, input.sourceImageUrl || "") : []),
  ];
  const sourceCandidates = [...new Set(found.filter(Boolean))];
  for (const candidate of sourceCandidates.slice(0, 16)) {
    const saved = await downloadToUploads(candidate, `${stamp}-kaynak.jpg`, input.sourceUrl || candidate);
    if (saved) {
      return { path: saved, kind: "upload", reason: "Kaynak haberi", remoteUrl: candidate };
    }
  }
  return null;
}

export async function pickTopicImage(input: ImageInput): Promise<ImagePick> {
  const stamp = `${input.draftId}-${Date.now()}`;
  const queries = await suggestImageQueries({
    title: input.title,
    summary: input.summary || "",
    topicHint: input.topicHint,
    settings: input.settings,
  });
  const metin = `${input.title} ${input.topicHint} ${input.summary || ""}`;
  if (/okul|ders zili|eğitim|öğrenci|öğretmen|bilsem/i.test(metin)) {
    queries.unshift("school classroom students", "teacher classroom");
  }
  if (/kaza|çarp|trafik|otomobil/i.test(metin)) {
    queries.unshift("traffic accident road car", "ambulance emergency street");
  }
  if (/kavga|asayiş|operasyon|gözaltı|polis/i.test(metin)) {
    queries.unshift("police officers patrol", "police station");
  }
  if (/dışişleri|bakan|saldır|israil|suudi|diplomat|kinad/i.test(metin)) {
    queries.unshift("foreign ministry press conference", "diplomacy government building");
  }
  if (/migren|sağlık|hastane|doktor/i.test(metin)) {
    queries.unshift("hospital patient headache", "medical clinic");
  }
  if (input.personName.trim()) {
    queries.unshift(`${input.personName} portrait`);
  }

  const found = await findFreeImage(queries, `${input.title} ${input.topicHint} ${input.summary || ""}`);
  if (found) {
    const saved = await downloadToUploads(found.url, `${stamp}-topic.jpg`);
    if (saved) {
      return {
        path: saved,
        kind: input.personName.trim() && /portrait/i.test(queries[0] || "") ? "person_alt" : "topic",
        reason: `AI sorgu: ${queries.slice(0, 2).join(" · ")} | telifsiz ${found.source}: ${found.title}`,
        remoteUrl: found.url,
      };
    }
  }

  const fallback = await saveBuffer(`${stamp}.png`, pngPlaceholder());
  return {
    path: fallback,
    kind: "topic",
    reason: `AI sorgu: ${queries.slice(0, 2).join(" · ") || input.topicHint || input.title} | telifsiz görsel yok, kapak üretildi.`,
    remoteUrl: "",
  };
}

export async function selectDraftImage(input: ImageInput): Promise<ImagePick> {
  return (await pickSourceImage(input)) || pickTopicImage(input);
}

export async function ensureSourcePhoto(draftId: string) {
  const draft = await prisma.draft.findUnique({
    where: { id: draftId },
    include: { assets: { orderBy: { createdAt: "desc" } } },
  });
  if (!draft) return null;
  if (draft.assets.some(isSourceAsset)) return draft;
  const settings = await getAiRuntime(draft.workspaceId);
  const source = await pickSourceImage({
    draftId: draft.id,
    personName: draft.personName,
    topicHint: draft.topicHint,
    title: draft.title,
    summary: draft.summary,
    settings,
    sourceUrl: draft.sourceUrl,
  });
  if (source) await savePick(draft.id, source);
  return prisma.draft.findUnique({
    where: { id: draftId },
    include: { assets: { orderBy: { createdAt: "desc" } } },
  });
}

export async function ensureDraftCover(draftId: string) {
  const draft = await prisma.draft.findUnique({
    where: { id: draftId },
    include: { assets: { orderBy: { createdAt: "desc" } } },
  });
  if (!draft) return;
  const settings = await getAiRuntime(draft.workspaceId);
  const input: ImageInput = {
    draftId: draft.id,
    personName: draft.personName,
    topicHint: draft.topicHint,
    title: draft.title,
    summary: draft.summary,
    settings,
    sourceUrl: draft.sourceUrl,
  };
  if (!draft.assets.some(isVideoAsset)) {
    const video = await pickSourceVideo({ draftId: draft.id, sourceUrl: draft.sourceUrl });
    if (video) {
      await prisma.draftAsset.create({
        data: {
          draftId: draft.id,
          path: video.path,
          kind: video.kind,
          reason: video.reason,
          remoteUrl: video.remoteUrl,
        },
      });
    }
  }
  if (!draft.assets.some(isSourceAsset)) {
    const source = await pickSourceImage(input);
    if (source) await savePick(draft.id, source);
  }
  if (!draft.assets.some(isTopicAsset)) {
    await savePick(draft.id, await pickTopicImage(input));
  }
}
