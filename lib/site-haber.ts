import { createHash, timingSafeEqual } from "node:crypto";
import type { Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { formatSourceDate } from "@/lib/extract";
import { pickSourceImage } from "@/lib/images";
import { siteHost } from "@/lib/prompt";
import { pickSourceVideo } from "@/lib/video";
import { getAiRuntime } from "@/lib/workspace";

/**
 * Sitenin panelinden elle girilen haber: metin değiştirilmeden taslak olur, seçilen Instagram / Facebook'ta
 * standart başlıklı çerçeveyle paylaşılır, bülten adayı olur; X için paket Telegram'a gider.
 */
export const SITE_MANUAL_SOURCE = "Site (elle)";

export type SiteHaberInput = {
  siteId: number;
  slug: string;
  url: string;
  baslik: string;
  spot: string;
  icerik: string;
  kapakUrl: string;
  videoUrl: string;
  kanallar: string[];
  yayinTarihi: string;
};

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

/** Authorization: Bearer <siteToken>: siteye yazarken kullanılan anahtarın aynısı. */
export async function workspaceBySiteToken(header: string | null): Promise<Workspace | null> {
  const token = (header || "").startsWith("Bearer ") ? header!.slice(7).trim() : "";
  if (!token || token.length < 12) return null;
  const candidates = await prisma.workspace.findMany({ where: { NOT: { siteToken: "" } } });
  const given = digest(token);
  let found: Workspace | null = null;
  for (const workspace of candidates) {
    if (timingSafeEqual(digest(workspace.siteToken.trim()), given)) found = workspace;
  }
  return found;
}

export function parseSiteHaber(body: Record<string, unknown>): SiteHaberInput | null {
  const text = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
  const url = text(body.url, 600);
  const baslik = text(body.baslik, 300);
  const icerik = text(body.icerik, 80_000);
  if (!/^https?:\/\//i.test(url) || baslik.length < 5 || icerik.length < 10) return null;
  const kanallar = (Array.isArray(body.kanallar) ? body.kanallar : [])
    .map((item) => String(item))
    .filter((item) => item === "instagram" || item === "facebook");
  return {
    siteId: Number(body.siteId) || 0,
    slug: text(body.slug, 300),
    url,
    baslik,
    spot: text(body.spot, 600),
    icerik,
    kapakUrl: text(body.kapakUrl, 1000),
    videoUrl: text(body.videoUrl, 1000),
    kanallar: [...new Set(kanallar)],
    yayinTarihi: text(body.yayinTarihi, 40),
  };
}

function paragraphs(text: string) {
  return text
    .replace(/\r/g, "")
    .split(/\n{2,}|\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** Metnin başından sınırı aşmadan tam paragraflar; hiç sığmazsa cümle sınırında keser. */
function fitParagraphs(parts: string[], max: number) {
  const out: string[] = [];
  let length = 0;
  for (const part of parts) {
    if (length + part.length + 2 > max) {
      if (!out.length) {
        const cut = part.slice(0, max);
        const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
        out.push(end > max * 0.5 ? cut.slice(0, end + 1) : `${cut.slice(0, max - 1)}…`);
      }
      break;
    }
    out.push(part);
    length += part.length + 2;
  }
  return out.join("\n\n");
}

/** Haber metni aynen: başlık, spot, gövde ve site adresi. X için başlık + link. */
export function manualCaptions(input: { baslik: string; spot: string; icerik: string; url: string; host: string }) {
  const body = paragraphs(input.icerik);
  const lead = input.spot && !body[0]?.startsWith(input.spot.slice(0, 40)) ? [input.spot] : [];
  const footer = `Ayrıntılar: ${input.host}`;
  const build = (max: number) => {
    const head = input.baslik;
    const room = max - head.length - footer.length - 8;
    return [head, fitParagraphs([...lead, ...body], room), footer].filter(Boolean).join("\n\n");
  };
  const xBase = input.baslik.length > 250 ? `${input.baslik.slice(0, 249)}…` : input.baslik;
  return {
    captionInstagram: build(2200),
    captionFacebook: build(5000),
    captionX: xBase,
    xLink: input.url,
  };
}

export async function createSiteDraft(workspace: Workspace, input: SiteHaberInput) {
  const dedupeKey = `site-elle::${input.url}`;
  const existing = await prisma.rawItem.findUnique({ where: { dedupeKey }, include: { drafts: true } });
  if (existing?.drafts[0]) return { draft: existing.drafts[0], created: false };

  let source = await prisma.source.findFirst({ where: { workspaceId: workspace.id, name: SITE_MANUAL_SOURCE } });
  if (!source) {
    source = await prisma.source.create({
      data: {
        workspaceId: workspace.id,
        type: "news_url",
        platform: "web",
        name: SITE_MANUAL_SOURCE,
        url: workspace.siteUrl || input.url,
        // Kaynak listesinde görünür ama taranmaz: haber site panelinden gelir.
        trust: "blocked",
      },
    });
  }

  const publishedAt = input.yayinTarihi && !Number.isNaN(Date.parse(input.yayinTarihi)) ? new Date(input.yayinTarihi) : new Date();
  const host = siteHost(workspace.siteUrl || "") || "ornekhaber.com";
  const captions = manualCaptions({ baslik: input.baslik, spot: input.spot, icerik: input.icerik, url: input.url, host });

  const raw = await prisma.rawItem.create({
    data: {
      workspaceId: workspace.id,
      sourceId: source.id,
      title: input.baslik,
      content: input.icerik,
      url: input.url,
      publishedAt,
      qualityScore: 100,
      dedupeKey,
      status: "drafted",
    },
  });
  const draft = await prisma.draft.create({
    data: {
      workspaceId: workspace.id,
      rawItemId: raw.id,
      title: input.baslik,
      summary: input.spot || paragraphs(input.icerik)[0] || input.baslik,
      body: input.icerik,
      captionX: captions.captionX,
      captionInstagram: captions.captionInstagram,
      captionFacebook: captions.captionFacebook,
      sourceName: SITE_MANUAL_SOURCE,
      sourceUrl: input.url,
      sourceDate: formatSourceDate(publishedAt),
      eventType: "diger",
      hook: "",
      siteSlug: input.slug,
      status: "ready",
      // Boş kanal listesi başka yerlerde "hepsi" sayılır (site dahil); kanal yoksa hiçbir yere gitmesin.
      channels: input.kanallar.join(",") || "none",
    },
  });

  const settings = await getAiRuntime(workspace.id);
  const [image, video] = await Promise.all([
    input.kapakUrl
      ? pickSourceImage({
          draftId: draft.id,
          personName: "",
          topicHint: "",
          title: input.baslik,
          summary: input.spot,
          settings,
          sourceImageUrl: input.kapakUrl,
        }).catch(() => null)
      : Promise.resolve(null),
    input.videoUrl
      ? pickSourceVideo({ draftId: draft.id, sourceVideoUrl: input.videoUrl }).catch(() => null)
      : Promise.resolve(null),
  ]);
  for (const asset of [video, image]) {
    if (!asset) continue;
    await prisma.draftAsset.create({
      data: { draftId: draft.id, path: asset.path, kind: asset.kind, reason: asset.reason, remoteUrl: asset.remoteUrl },
    });
  }
  return { draft, created: true };
}
