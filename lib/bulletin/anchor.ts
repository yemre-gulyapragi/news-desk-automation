import { mkdir, rm, stat, writeFile } from "fs/promises";
import path from "path";
import sharp from "sharp";
import type { AnchorRole } from "@/lib/bulletin/script";
import { publicOrigin } from "@/lib/social-publish";

/** Spiker referans görselleri: public/brand/anchor/{workspaceId}-{female|male}.jpg (dikey 1080x1920). */
const ANCHOR_DIR = path.join(process.cwd(), "public", "brand", "anchor");
export const ANCHOR_IMAGE = { width: 1080, height: 1920 };
const MIN_SIDE = 400;

export const ROLE_LABELS: Record<AnchorRole, string> = { female: "Kadın spiker", male: "Erkek spiker" };

export type AnchorImageInfo = { exists: boolean; url: string; width: number; height: number };

export function anchorImagePath(workspaceId: string, role: AnchorRole) {
  return path.join(ANCHOR_DIR, `${workspaceId}-${role}.jpg`);
}

/**
 * Görselin API adresi. Kaggle ve D-ID bu adresten indirir; D-ID adresin .jpg ile bitmesini ister,
 * bu yüzden statik dosya yerine uzantılı API yolu kullanılır.
 */
export function anchorImageUrl(workspaceId: string, role: AnchorRole, absolute = false) {
  return `${absolute ? publicOrigin() : ""}/api/anchor-media/${workspaceId}-${role}.jpg`;
}

export async function anchorImageInfo(workspaceId: string, role: AnchorRole): Promise<AnchorImageInfo> {
  const file = anchorImagePath(workspaceId, role);
  const info = await stat(file).catch(() => null);
  if (!info) return { exists: false, url: "", width: 0, height: 0 };
  const meta = await sharp(file).metadata().catch(() => ({ width: 0, height: 0 }));
  return {
    exists: true,
    url: `${anchorImageUrl(workspaceId, role)}?v=${Math.round(info.mtimeMs)}`,
    width: meta.width || 0,
    height: meta.height || 0,
  };
}

/**
 * Referans görseli dikey 1080x1920 jpeg olarak kaydeder. 9:16 olmayan görsel ortadan kırpılır
 * (yüz genelde ortada/üstte olduğundan üst kısım korunur); uyarı döner.
 */
export async function saveAnchorImage(workspaceId: string, role: AnchorRole, buffer: Buffer) {
  await mkdir(ANCHOR_DIR, { recursive: true });
  const meta = await sharp(buffer).rotate().metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (width < MIN_SIDE || height < MIN_SIDE) {
    throw new Error(`Görsel en az ${MIN_SIDE}x${MIN_SIDE} olmalı; net, kameraya dönük dikey bir spiker portresi yükle.`);
  }
  const ratio = width / height;
  const target = ANCHOR_IMAGE.width / ANCHOR_IMAGE.height;
  const warning =
    Math.abs(ratio - target) > 0.08
      ? `Görsel ${width}x${height}; dikey 9:16 değil, 1080x1920'ye kırpıldı. En iyi sonuç için 9:16 üret.`
      : "";
  const jpeg = await sharp(buffer)
    .rotate()
    .resize(ANCHOR_IMAGE.width, ANCHOR_IMAGE.height, { fit: "cover", position: "north" })
    .jpeg({ quality: 92 })
    .toBuffer();
  await writeFile(anchorImagePath(workspaceId, role), jpeg);
  return { url: anchorImageUrl(workspaceId, role), warning };
}

export async function removeAnchorImage(workspaceId: string, role: AnchorRole) {
  await rm(anchorImagePath(workspaceId, role), { force: true }).catch(() => undefined);
}

export function publicOriginIsHttps() {
  const origin = publicOrigin();
  return /^https:\/\//i.test(origin) && !/localhost|127\.0\.0\.1/i.test(origin);
}
