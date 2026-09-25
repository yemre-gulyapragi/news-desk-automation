import { readFile } from "fs/promises";
import path from "path";
import sharp from "sharp";
import { FETCH_HEADERS } from "@/lib/extract";

const IMAGE_HEADERS = {
  ...FETCH_HEADERS,
  Accept: "image/jpeg,image/png;q=0.8,image/webp;q=0.1,*/*;q=0.05",
};

export function sniffImage(buffer: Buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpeg";
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return "png";
  }
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    return "webp";
  }
  if (buffer.toString("ascii", 0, 3) === "GIF") return "gif";
  return "unknown";
}

export async function loadRawImage(assetPath: string, referer = ""): Promise<Buffer | null> {
  try {
    if (/^https?:\/\//i.test(assetPath)) {
      const tries = [
        { ...IMAGE_HEADERS, ...(referer ? { Referer: referer } : {}) },
        { ...IMAGE_HEADERS, Referer: new URL(assetPath).origin + "/" },
        { ...IMAGE_HEADERS },
      ];
      for (const headers of tries) {
        const response = await fetch(assetPath, { headers, redirect: "follow" });
        if (!response.ok) continue;
        const buffer = Buffer.from(await response.arrayBuffer());
        if (sniffImage(buffer) !== "unknown") return buffer;
      }
      return null;
    }
    const file = path.join(process.cwd(), "public", assetPath.replace(/^\//, ""));
    const buffer = await readFile(file);
    return sniffImage(buffer) === "unknown" ? null : buffer;
  } catch {
    return null;
  }
}

export async function toInstagramJpeg(buffer: Buffer): Promise<Buffer> {
  const meta = await sharp(buffer).rotate().metadata();
  const width = meta.width || 1080;
  const height = meta.height || 1080;
  const ratio = width / height;
  const minRatio = 4 / 5;
  const maxRatio = 1.91;
  let extract: { left: number; top: number; width: number; height: number } | undefined;
  if (ratio < minRatio) {
    const nextHeight = Math.max(1, Math.round(width / minRatio));
    extract = {
      left: 0,
      top: Math.max(0, Math.round((height - nextHeight) / 2)),
      width,
      height: Math.min(height, nextHeight),
    };
  } else if (ratio > maxRatio) {
    const nextWidth = Math.max(1, Math.round(height * maxRatio));
    extract = {
      left: Math.max(0, Math.round((width - nextWidth) / 2)),
      top: 0,
      width: Math.min(width, nextWidth),
      height,
    };
  }

  let pipeline = sharp(buffer).rotate();
  if (extract) pipeline = pipeline.extract(extract);
  return pipeline
    .resize({ width: 1440, height: 1440, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 86 })
    .toBuffer();
}

export function isFramedAsset(asset: { path?: string; reason?: string | null }) {
  return /cerceve-(feed|story)|Ornek (çerçeve|hikaye)/i.test(`${asset.path || ""} ${asset.reason || ""}`);
}

export async function toPlainJpeg(buffer: Buffer): Promise<Buffer> {
  return sharp(buffer)
    .rotate()
    .resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toBuffer();
}

export async function jpegFromPath(
  assetPath: string,
  referer = "",
  opts?: { preserve?: boolean },
): Promise<Buffer | null> {
  if (/\.(mp4|mov|m4v|webm)(\?|$)/i.test(assetPath)) return null;
  const raw = await loadRawImage(assetPath, referer);
  if (!raw || raw.length < 4_000) return null;
  try {
    const meta = await sharp(raw).rotate().metadata();
    if ((meta.width || 0) < 300 || (meta.height || 0) < 200) return null;
  } catch {
    if (sniffImage(raw) !== "jpeg") return null;
  }
  const preserve = opts?.preserve || isFramedAsset({ path: assetPath });
  try {
    return preserve ? await toPlainJpeg(raw) : await toInstagramJpeg(raw);
  } catch {
    try {
      return await sharp(raw).rotate().jpeg({ quality: 86 }).toBuffer();
    } catch {
      return sniffImage(raw) === "jpeg" ? raw : null;
    }
  }
}

export async function jpegFromAsset(
  asset: { path: string; remoteUrl?: string | null; reason?: string | null },
  referer = "",
  opts?: { preserve?: boolean },
): Promise<Buffer | null> {
  const preserve = opts?.preserve || isFramedAsset(asset);
  return (
    (await jpegFromPath(asset.path, referer, { preserve })) ||
    (asset.remoteUrl ? await jpegFromPath(asset.remoteUrl, referer, { preserve }) : null)
  );
}
