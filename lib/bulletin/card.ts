import sharp from "sharp";
import type { BulletinDraft } from "@/lib/bulletin/select";
import { STORY_SIZE } from "@/lib/frame";
import { ensureSourcePhoto, isSocialPhotoAsset } from "@/lib/images";
import { jpegFromAsset } from "@/lib/jpeg";
import { isVideoAsset, probe, resolveLocalVideoPath } from "@/lib/video";

/** Bülten çerçevesiz, tam ekran dikey Reels (1080x1920). */
export const FULL = { width: STORY_SIZE.width, height: STORY_SIZE.height };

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
  return `<text x="${FULL.width / 2}" y="${y}" text-anchor="middle" fill="${opts?.fill || "#ffffff"}" font-size="${size}" font-weight="${opts?.weight ?? 700}" font-family="${FONT}"${opts?.spacing ? ` letter-spacing="${opts.spacing}"` : ""}>${escapeXml(text)}</text>`;
}

function cardSvg(body: string) {
  return Buffer.from(
    `<svg width="${FULL.width}" height="${FULL.height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#7a1220"/>
          <stop offset="1" stop-color="#3d070d"/>
        </linearGradient>
      </defs>
      <rect width="100%" height="100%" fill="url(#g)"/>
      <rect x="70" y="260" width="${FULL.width - 140}" height="${FULL.height - 620}" fill="none" stroke="${GOLD}" stroke-opacity="0.55" stroke-width="3" rx="28"/>
      ${body}
    </svg>`,
  );
}

/** Giriş kartı (spiker yoksa): marka + "AKŞAM BÜLTENİ" + tarih. */
export async function introCard(brand: string, longDate: string) {
  const brandSize = fitFont(brand, FULL.width - 220, 96, 48, 0.62);
  const mid = FULL.height / 2 - 120;
  const svg = cardSvg(
    [
      line("GÜNÜN ÖZETİ", mid - 260, 32, { fill: GOLD, weight: 600, spacing: "6" }),
      line(brand, mid - 120, brandSize),
      `<rect x="${FULL.width / 2 - 120}" y="${mid - 60}" width="240" height="6" fill="${GOLD}"/>`,
      line("AKŞAM BÜLTENİ", mid + 50, 76, { spacing: "4" }),
      line(longDate, mid + 170, 56, { weight: 500 }),
    ].join(""),
  );
  return sharp(svg).png().toBuffer();
}

/** Kapanış kartı (spiker yoksa): "Detaylar {host} sitesinde, iyi akşamlar" — videoda tek kez görünür. */
export async function outroCard(brand: string, host: string) {
  const hostSize = fitFont(host || brand, FULL.width - 240, 80, 40, 0.66);
  const mid = FULL.height / 2 - 120;
  const svg = cardSvg(
    [
      line(brand, mid - 260, 44, { fill: GOLD, weight: 600 }),
      line("Detaylar", mid - 110, 60, { weight: 500 }),
      line(host || "sitemizde", mid, hostSize),
      line(host ? "sitesinde" : "", mid + 90, 60, { weight: 500 }),
      `<rect x="${FULL.width / 2 - 120}" y="${mid + 150}" width="240" height="6" fill="${GOLD}"/>`,
      line("İyi akşamlar", mid + 260, 60, { weight: 500 }),
    ].join(""),
  );
  return sharp(svg).png().toBuffer();
}

/** Görseli olmayan haber için koyu kart (manşet altyazıda zaten görünür). */
export async function fallbackBroll(sourceName: string) {
  const svg = Buffer.from(
    `<svg width="${FULL.width}" height="${FULL.height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#14181f"/>
      <circle cx="${FULL.width / 2}" cy="${FULL.height / 2 - 260}" r="130" fill="${BURGUNDY}"/>
      <text x="${FULL.width / 2}" y="${FULL.height / 2 - 225}" text-anchor="middle" fill="#ffffff" font-size="130" font-weight="700" font-family="${FONT}">!</text>
      <text x="${FULL.width / 2}" y="${FULL.height / 2 - 30}" text-anchor="middle" fill="#8d95a3" font-size="42" font-family="${FONT}">${escapeXml(sourceName || "Haber")}</text>
    </svg>`,
  );
  return sharp(svg).png().toBuffer();
}

/**
 * Fotoğrafı tam ekran dikey kareye yerleştirir: aynı fotoğrafın karartılmış bulanık hali arka planda,
 * fotoğrafın tamamı ortada (yatay fotoğrafın kenarları kesilmez).
 */
export async function fullscreenStill(photo: Buffer) {
  const background = await sharp(photo)
    .resize(FULL.width / 4, FULL.height / 4, { fit: "cover" })
    .blur(12)
    .modulate({ brightness: 0.55 })
    .resize(FULL.width, FULL.height)
    .toBuffer();
  const foreground = await sharp(photo).resize(FULL.width, FULL.height, { fit: "inside" }).toBuffer();
  const meta = await sharp(foreground).metadata();
  const left = Math.round((FULL.width - (meta.width || FULL.width)) / 2);
  const top = Math.round((FULL.height - (meta.height || FULL.height)) / 2);
  return sharp(background)
    .composite([{ input: foreground, left, top }])
    .jpeg({ quality: 90 })
    .toBuffer();
}

/** Sol üst köşe logosu: site adı + "AKŞAM BÜLTENİ". */
export async function logoBug(wordmark: string) {
  const width = 420;
  const height = 118;
  const size = fitFont(wordmark, width - 48, 46, 28, 0.6);
  const svg = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${width}" height="${height}" rx="18" fill="${BURGUNDY}" fill-opacity="0.92"/>
      <rect x="0" y="${height - 8}" width="${width}" height="8" fill="${GOLD}"/>
      <text x="24" y="58" fill="#ffffff" font-size="${size}" font-weight="800" font-family="${FONT}">${escapeXml(wordmark)}</text>
      <text x="26" y="94" fill="${GOLD}" font-size="24" font-weight="700" letter-spacing="4" font-family="${FONT}">AKŞAM BÜLTENİ</text>
    </svg>`,
  );
  return sharp(svg).png().toBuffer();
}

export type BrollSource =
  | { kind: "video"; file: string; duration: number }
  | { kind: "photo"; buffer: Buffer }
  | { kind: "card"; buffer: Buffer };

/**
 * Haber için tam ekran görüntü: yalnızca haberin kendi videosu veya kendi fotoğrafı (kaynak haberden ya da elle yüklenen).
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
      // fotoğrafa düş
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
    if (jpeg) {
      const still = await fullscreenStill(jpeg).catch(() => null);
      if (still) return { kind: "photo", buffer: still };
    }
  }
  return { kind: "card", buffer: await fallbackBroll(draft.sourceName) };
}
