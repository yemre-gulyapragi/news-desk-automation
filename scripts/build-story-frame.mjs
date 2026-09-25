import { writeFile } from "fs/promises";
import path from "path";
import sharp from "sharp";

const incoming = path.join(process.cwd(), "public", "brand", "_incoming-story.jpg");
const brand = path.join(process.cwd(), "public", "brand");
const STORY = { width: 1080, height: 1920 };

const meta = await sharp(incoming).metadata();
const { data, info } = await sharp(incoming).raw().toBuffer({ resolveWithObject: true });
const w = info.width;
const h = info.height;
const c = info.channels;

function px(x, y) {
  const i = (y * w + x) * c;
  return [data[i], data[i + 1], data[i + 2]];
}
function isBurgundy(r, g, b) {
  return r > 70 && r < 150 && g < 50 && b < 60 && r - g > 45;
}
function isWhite(r, g, b) {
  return r > 235 && g > 235 && b > 235;
}
function isGold(r, g, b) {
  return r > 160 && g > 110 && g < 190 && b < 90 && r - b > 80;
}
function isCheck(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max - min < 22 && r > 140 && r < 250 && !isWhite(r, g, b);
}

let goldY = 0;
for (let y = 80; y < 280; y += 1) {
  let hits = 0;
  for (let x = 80; x < w - 20; x += 4) {
    if (isGold(...px(x, y))) hits += 1;
  }
  if (hits > 40) {
    goldY = y;
    break;
  }
}

let titleTop = h;
for (let y = h - 1; y > 400; y -= 1) {
  if (!isBurgundy(...px(Math.round(w / 2), y))) {
    titleTop = y + 1;
    break;
  }
}

let strip = 0;
const midY = Math.round((goldY + titleTop) / 2);
for (let x = 0; x < 220; x += 1) {
  if (isBurgundy(...px(x, midY))) strip = x + 1;
  else break;
}

const scaleX = STORY.width / w;
const scaleY = STORY.height / h;
const hole = {
  left: Math.round(strip * scaleX),
  top: Math.round((goldY + 3) * scaleY),
  width: Math.round((w - strip) * scaleX),
  height: Math.round((titleTop - goldY - 3) * scaleY),
};
const title = {
  left: 40,
  top: Math.round(titleTop * scaleY) + 12,
  width: 1000,
  height: STORY.height - Math.round(titleTop * scaleY) - 16,
};

console.log(JSON.stringify({ src: { w, h }, goldY, titleTop, strip, hole, title }, null, 2));

const resized = await sharp(incoming).resize(STORY.width, STORY.height, { fit: "fill" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const raw = resized.data;
const iw = resized.info.width;
const titleCut = hole.top + hole.height;
for (let i = 0; i < raw.length; i += 4) {
  const r = raw[i];
  const g = raw[i + 1];
  const b = raw[i + 2];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const checker = max - min < 20 && r > 140 && r < 250 && !(r > 240 && g > 240 && b > 240);
  if (!checker) continue;
  const y = Math.floor(i / 4 / iw);
  if (y >= titleCut) {
    raw[i] = 118;
    raw[i + 1] = 20;
    raw[i + 2] = 31;
    raw[i + 3] = 255;
  } else {
    raw[i + 3] = 0;
  }
}

const city = Buffer.from(`<svg width="1080" height="${hole.top}" xmlns="http://www.w3.org/2000/svg">
  <rect x="640" y="${Math.max(80, hole.top - 116)}" width="440" height="112" fill="#ffffff"/>
  <text x="1048" y="${Math.max(140, hole.top - 34)}" text-anchor="end" fill="#D4A017" font-size="30" font-weight="600" letter-spacing="4" font-family="Arial, 'Segoe UI', sans-serif">ŞANLIURFA</text>
</svg>`);

const cleaned = await sharp(raw, { raw: { width: iw, height: resized.info.height, channels: 4 } }).png().toBuffer();
const corrected = await sharp(cleaned).composite([{ input: city, left: 0, top: 0 }]).png().toBuffer();
const punched = await sharp(corrected)
  .ensureAlpha()
  .composite([
    {
      input: Buffer.from(`<svg width="${STORY.width}" height="${STORY.height}" xmlns="http://www.w3.org/2000/svg">
        <rect x="${hole.left}" y="${hole.top}" width="${hole.width}" height="${hole.height}" rx="80" ry="80" fill="#ffffff"/>
      </svg>`),
      blend: "dest-out",
    },
  ])
  .png()
  .toBuffer();

await writeFile(path.join(brand, "frame-story.png"), punched);
await writeFile(path.join(brand, "frame-source-story.png"), corrected);
await writeFile(path.join(brand, "_story-layout.json"), JSON.stringify({ hole, title }, null, 2));
console.log("wrote frame-story.png");
