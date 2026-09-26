import sharp from "sharp";
import type { BulletinDraft } from "@/lib/bulletin/select";
import { STORY_PHOTO } from "@/lib/frame";
import { ensureSourcePhoto, isSocialPhotoAsset } from "@/lib/images";
import { jpegFromAsset } from "@/lib/jpeg";
import { isVideoAsset, probe, resolveLocalVideoPath } from "@/lib/video";

/** Haber görselinin/videosunun kapladığı alan (pencere üst ~2/3'ü). */
export const BROLL = { left: STORY_PHOTO.left, top: STORY_PHOTO.top, width: STORY_PHOTO.width, height: 900 };
/** Giriş/kapanış kartı tüm pencereyi kaplar. */
export const CARD = { left: STORY_PHOTO.left, top: STORY_PHOTO.top, width: STORY_PHOTO.width, height: STORY_PHOTO.height };

const BURGUNDY = "#630c15";
const GOLD = "#d4a017";
const FONT = "Arial, 'Segoe UI', 'DejaVu Sans', sans-serif";

function escapeXml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** charWidth: harf başına ortalama genişlik (em); kalın DejaVu Sans'ta ~0.66. */
function fitFont(text: string, maxWidth: number, preferred: number, min = 36, charWidth = 0.58) {
  for (let size = preferred; size >= min; size -= 2) {
    if (text.length * size * charWidth <= maxWidth) return size;
  }
  return min;
}

function line(text: string, y: number, size: number, opts?: { weight?: number; fill?: string; spacing?: string }) {
  return `<text x="${CARD.width / 2}" y="${y}" text-anchor="middle" fill="${opts?.fill || "#ffffff"}" font-size="${size}" font-weight="${opts?.weight ?? 700}" font-family="${FONT}"${opts?.spacing ? ` letter-spacing="${opts.spacing}"` : ""}>${escapeXml(text)}</text>`;
}

function cardSvg(body: string) {
  return Buffer.from(
    `<svg width="${CARD.width}" height="${CARD.height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#7a1220"/>
          <stop offset="1" stop-color="#3d070d"/>
        </linearGradient>
      </defs>
      <rect width="100%" height="100%" fill="url(#g)"/>
      <rect x="60" y="60" width="${CARD.width - 120}" height="${CARD.height - 120}" fill="none" stroke="${GOLD}" stroke-opacity="0.55" stroke-width="3" rx="24"/>
      ${body}
    </svg>`,
  );
}

/** Giriş kartı: marka + "AKŞAM BÜLTENİ" + tarih. */
export async function introCard(brand: string, longDate: string) {
  const brandSize = fitFont(brand, CARD.width - 160, 96, 48);
  const mid = CARD.height / 2;
  const svg = cardSvg(
    [
      line("CANLI DEĞİL · GÜNÜN ÖZETİ", mid - 260, 30, { fill: GOLD, weight: 600, spacing: "6" }),
      line(brand, mid - 120, brandSize),
      `<rect x="${CARD.width / 2 - 120}" y="${mid - 60}" width="240" height="6" fill="${GOLD}"/>`,
      line("AKŞAM BÜLTENİ", mid + 50, 72, { spacing: "4" }),
      line(longDate, mid + 170, 54, { weight: 500 }),
    ].join(""),
  );
  return sharp(svg).png().toBuffer();
}

/** Kapanış kartı: "Detaylar {host} sitesinde, iyi akşamlar" — videoda tek kez görünür. */
export async function outroCard(brand: string, host: string) {
  const hostSize = fitFont(host || brand, CARD.width - 200, 80, 40, 0.66);
  const mid = CARD.height / 2;
  const svg = cardSvg(
    [
      line(brand, mid - 260, 44, { fill: GOLD, weight: 600 }),
      line("Detaylar", mid - 110, 60, { weight: 500 }),
      line(host || "sitemizde", mid, hostSize),
      line(host ? "sitesinde" : "", mid + 90, 60, { weight: 500 }),
      `<rect x="${CARD.width / 2 - 120}" y="${mid + 150}" width="240" height="6" fill="${GOLD}"/>`,
      line("İyi akşamlar", mid + 260, 60, { weight: 500 }),
    ].join(""),
  );
  return sharp(svg).png().toBuffer();
}

/** Görseli olmayan haber için koyu kart (manşet altyazıda zaten görünür). */
export async function fallbackBroll(sourceName: string) {
  const svg = Buffer.from(
    `<svg width="${BROLL.width}" height="${BROLL.height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#14181f"/>
      <circle cx="${BROLL.width / 2}" cy="${BROLL.height / 2 - 40}" r="120" fill="${BURGUNDY}"/>
      <text x="${BROLL.width / 2}" y="${BROLL.height / 2 - 12}" text-anchor="middle" fill="#ffffff" font-size="120" font-weight="700" font-family="${FONT}">!</text>
      <text x="${BROLL.width / 2}" y="${BROLL.height / 2 + 200}" text-anchor="middle" fill="#8d95a3" font-size="40" font-family="${FONT}">${escapeXml(sourceName || "Haber")}</text>
    </svg>`,
  );
  return sharp(svg).png().toBuffer();
}

export type BrollSource = { kind: "image"; buffer: Buffer } | { kind: "video"; file: string; duration: number };

/**
 * Haber için b-roll: yalnızca haberin kendi videosu veya kendi fotoğrafı (kaynak haberden ya da elle yüklenen).
 * Stok/konu görseli asla kullanılmaz; hiçbiri yoksa koyu kart.
 */
export async function brollForDraft(draft: BulletinDraft): Promise<BrollSource> {
  const video = draft.assets.find(
    (item) => isVideoAsset(item) && !/Ornek (hikaye|video)/i.test(item.reason) && !/^https?:\/\//i.test(item.path),
  );
  if (video) {
    try {
      const file = await resolveLocalVideoPath(video);
      if (file) {
        const info = await probe(file);
        if (Number.isFinite(info.duration) && info.duration >= 2) return { kind: "video", file, duration: info.duration };
      }
    } catch {
      // görsele düş
    }
  }
  let assets = draft.assets;
  if (!assets.some(isSocialPhotoAsset)) {
    // Kaynak haberdeki fotoğraf henüz çekilmemişse bir kez dene
    const refreshed = await ensureSourcePhoto(draft.id).catch(() => null);
    if (refreshed?.assets) assets = refreshed.assets;
  }
  const photo = assets.find(isSocialPhotoAsset);
  if (photo) {
    const jpeg = await jpegFromAsset(photo, draft.sourceUrl || "", { preserve: true }).catch(() => null);
    if (jpeg) return { kind: "image", buffer: jpeg };
  }
  return { kind: "image", buffer: await fallbackBroll(draft.sourceName) };
}
