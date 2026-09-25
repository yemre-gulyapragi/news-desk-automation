import { mkdir, writeFile } from "fs/promises";
import path from "path";
import sharp from "sharp";

const incoming = path.join(process.cwd(), "public", "brand", "_incoming-frame.jpg");
const brand = path.join(process.cwd(), "public", "brand");

const FEED = { width: 1080, height: 1350 };
const STORY = { width: 1080, height: 1920 };
const FEED_PHOTO = { left: 34, top: 206, width: 1046, height: 955 };
const STORY_PHOTO = { left: 34, top: 206, width: 1046, height: 1525 };
const RADIUS = 80;

const city = Buffer.from(`<svg width="1080" height="206" xmlns="http://www.w3.org/2000/svg">
  <rect x="640" y="90" width="440" height="112" fill="#ffffff"/>
  <text x="1048" y="172" text-anchor="end" fill="#D4A017" font-size="30" font-weight="600" letter-spacing="4" font-family="Arial, 'Segoe UI', sans-serif">ŞANLIURFA</text>
</svg>`);

function holeCut(size, hole, radius) {
  return Buffer.from(`<svg width="${size.width}" height="${size.height}" xmlns="http://www.w3.org/2000/svg">
    <rect x="${hole.left}" y="${hole.top}" width="${hole.width}" height="${hole.height}" rx="${radius}" ry="${radius}" fill="#ffffff"/>
  </svg>`);
}

async function punch(overlay, size, hole) {
  return sharp(overlay)
    .ensureAlpha()
    .composite([{ input: holeCut(size, hole, RADIUS), blend: "dest-out" }])
    .png()
    .toBuffer();
}

await mkdir(brand, { recursive: true });

const resized = await sharp(incoming).resize(FEED.width, FEED.height, { fit: "fill" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const { data, info } = resized;
const titleTop = FEED_PHOTO.top + FEED_PHOTO.height;
for (let i = 0; i < data.length; i += 4) {
  const r = data[i];
  const g = data[i + 1];
  const b = data[i + 2];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const checker = max - min < 20 && r > 140 && r < 250 && !(r > 240 && g > 240 && b > 240);
  if (!checker) continue;
  const y = Math.floor(i / 4 / info.width);
  if (y >= titleTop) {
    data[i] = 118;
    data[i + 1] = 20;
    data[i + 2] = 31;
    data[i + 3] = 255;
  } else {
    data[i + 3] = 0;
  }
}
const cleaned = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
const corrected = await sharp(cleaned).composite([{ input: city, left: 0, top: 0 }]).png().toBuffer();
const feed = await punch(corrected, FEED, FEED_PHOTO);

const headerH = FEED_PHOTO.top;
const titleH = FEED.height - (FEED_PHOTO.top + FEED_PHOTO.height);
const [header, titleBand, leftStrip] = await Promise.all([
  sharp(feed).extract({ left: 0, top: 0, width: FEED.width, height: headerH }).png().toBuffer(),
  sharp(feed).extract({ left: 0, top: FEED.height - titleH, width: FEED.width, height: titleH }).png().toBuffer(),
  sharp(feed)
    .extract({ left: 0, top: headerH, width: FEED_PHOTO.left, height: FEED_PHOTO.height })
    .resize(FEED_PHOTO.left, STORY_PHOTO.height, { fit: "fill" })
    .png()
    .toBuffer(),
]);
const storyCanvas = await sharp({
  create: { width: STORY.width, height: STORY.height, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
})
  .composite([
    { input: header, left: 0, top: 0 },
    { input: leftStrip, left: 0, top: STORY_PHOTO.top },
    { input: titleBand, left: 0, top: STORY.height - titleH },
  ])
  .png()
  .toBuffer();
const story = await punch(storyCanvas, STORY, STORY_PHOTO);

await writeFile(path.join(brand, "frame-source.png"), corrected);
await writeFile(path.join(brand, "frame-feed.png"), feed);
await writeFile(path.join(brand, "frame-story.png"), story);

const sample = await sharp({
  create: { width: 1400, height: 900, channels: 3, background: { r: 70, g: 90, b: 110 } },
})
  .jpeg()
  .toBuffer();

const titleSvg = (box, text) =>
  Buffer.from(`<svg width="${box.width}" height="${box.height}" xmlns="http://www.w3.org/2000/svg">
    <text x="${Math.round(box.width / 2)}" y="${Math.round(box.height / 2 + 16)}" text-anchor="middle" fill="#ffffff" font-size="42" font-weight="700" font-family="Arial, 'Segoe UI', sans-serif">${text}</text>
  </svg>`);

const FEED_TITLE = { left: 40, top: 1172, width: 1000, height: 168 };
const STORY_TITLE = { left: 40, top: 1742, width: 1000, height: 168 };

async function preview(template, size, hole, titleBox, name) {
  const photo = await sharp(sample)
    .resize(hole.width, hole.height, { fit: "contain", background: { r: 0, g: 0, b: 0 } })
    .jpeg()
    .toBuffer();
  const out = await sharp({
    create: { width: size.width, height: size.height, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .composite([
      { input: photo, left: hole.left, top: hole.top },
      { input: template, left: 0, top: 0 },
      { input: titleSvg(titleBox, "Örnek haber başlığı"), left: titleBox.left, top: titleBox.top },
    ])
    .jpeg({ quality: 85 })
    .toBuffer();
  await writeFile(path.join(brand, name), out);
}

await preview(feed, FEED, FEED_PHOTO, FEED_TITLE, "_preview-feed.jpg");
await preview(story, STORY, STORY_PHOTO, STORY_TITLE, "_preview-story.jpg");
console.log({ titleH, feed: await sharp(feed).metadata(), story: await sharp(story).metadata() });
