import type { Draft } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ensureDraftCover, isPlaceholderAsset, isSourceAsset, isTopicAsset } from "@/lib/images";
import { jpegFromAsset } from "@/lib/jpeg";
import { cleanSiteTitle, formatSiteBody } from "@/lib/site-format";

function publicOrigin() {
  return (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
}

function mediaJpegUrl(assetId: string) {
  return `${publicOrigin()}/api/media/${assetId}.jpg`;
}

export async function probeSiteEndpoint(siteUrl: string) {
  const base = siteUrl.trim().replace(/\/$/, "");
  if (!base) return { ok: false as const, error: "Site adresi boş." };
  const endpoint = `${base}/api/otomasyon/haber`;
  const response = await fetch(endpoint, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(12000),
  }).catch(() => null);
  if (!response) {
    return {
      ok: false as const,
      error: "Siteye ulaşılamadı. Domain, HTTPS veya DNS yanlış olabilir.",
    };
  }
  if (response.status === 404) {
    return { ok: false as const, error: "Bu adreste otomasyon API yok. Yeni domaini tam yaz: https://..." };
  }
  return { ok: true as const };
}

export async function publishDraftToSite(draft: Draft) {
  const workspace = await prisma.workspace.findUnique({ where: { id: draft.workspaceId } });
  if (!workspace?.siteUrl.trim() || !workspace.siteToken.trim()) {
    return { ok: false, error: "Site adresi ve anahtar yok. Yapay zeka API sayfasından bağla." };
  }

  await ensureDraftCover(draft.id);
  const assets = await prisma.draftAsset.findMany({
    where: { draftId: draft.id },
    orderBy: { createdAt: "desc" },
  });
  const siteAsset =
    assets.find(isSourceAsset) ||
    assets.find((item) => isTopicAsset(item) && !isPlaceholderAsset(item)) ||
    assets.find((item) => isTopicAsset(item)) ||
    assets.find((item) => !/\.(mp4|mov|m4v|webm)(\?|$)/i.test(item.path));
  const jpeg = siteAsset ? await jpegFromAsset(siteAsset) : null;
  const kapakUrl = siteAsset ? mediaJpegUrl(siteAsset.id) : "";

  const endpoint = `${workspace.siteUrl.replace(/\/$/, "")}/api/otomasyon/haber`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${workspace.siteToken}`,
    },
    body: JSON.stringify({
      baslik: cleanSiteTitle(draft.title, draft.sourceName),
      spot: draft.summary.trim(),
      icerik: formatSiteBody(draft.body, draft.sourceName, draft.sourceUrl),
      kaynakAd: draft.sourceName,
      kaynakUrl: draft.sourceUrl,
      kapakUrl,
      kapakBase64: jpeg ? jpeg.toString("base64") : "",
    }),
    signal: AbortSignal.timeout(30000),
  }).catch(() => null);
  if (!response) {
    return { ok: false, error: "Siteye ulaşılamadı. Domain değiştiyse Yapay zeka API sayfasından yeni adresi kaydet." };
  }

  const data = (await response.json().catch(() => ({}))) as { ok?: boolean; slug?: string; url?: string; hata?: string };
  if (!response.ok || !data.ok) {
    return { ok: false, error: data.hata || `Site yanıtı ${response.status}` };
  }
  return { ok: true, slug: data.slug || "", url: data.url || "" };
}
