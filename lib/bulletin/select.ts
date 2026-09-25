import type { Draft, DraftAsset, RawItem } from "@prisma/client";
import { prisma } from "@/lib/db";
import { istanbulDayRange, previousDate } from "@/lib/bulletin/time";

export type BulletinDraft = Draft & { rawItem: RawItem; assets: DraftAsset[] };

export type SelectResult =
  | { ok: true; drafts: BulletinDraft[]; fromPreviousDay: number }
  | { ok: false; reason: string; found: number; candidates: BulletinDraft[] };

const STOPWORDS = new Set([
  "ve",
  "ile",
  "bir",
  "bu",
  "da",
  "de",
  "için",
  "olan",
  "olarak",
  "ise",
  "mi",
  "mı",
  "ne",
  "ki",
  "çok",
  "daha",
  "en",
  "the",
  "a",
]);

function tokens(text: string) {
  return new Set(
    text
      .toLocaleLowerCase("tr-TR")
      .replace(/[^a-zçğıöşü0-9\s]/gi, " ")
      .split(/\s+/)
      .filter((word) => word.length > 2 && !STOPWORDS.has(word)),
  );
}

function jaccard(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const word of a) if (b.has(word)) common += 1;
  return common / (a.size + b.size - common);
}

export function topicKey(draft: { topicHint: string; title: string }) {
  const hint = tokens(draft.topicHint);
  const source = hint.size ? [...hint] : [...tokens(draft.title)].slice(0, 3);
  return source.sort().join(" ") || draft.title.toLocaleLowerCase("tr-TR").slice(0, 30);
}

function isPublished(draft: Draft) {
  return (
    draft.status === "ready" &&
    Boolean(draft.siteSlug || draft.facebookPostId || draft.instagramPostId || draft.instagramStoryId || draft.xPostId)
  );
}

async function publishedDraftsOn(workspaceId: string, date: string) {
  const { start, end } = istanbulDayRange(date);
  const drafts = await prisma.draft.findMany({
    where: {
      workspaceId,
      status: "ready",
      OR: [
        { socialPublishedAt: { gte: start, lt: end } },
        { updatedAt: { gte: start, lt: end } },
        { createdAt: { gte: start, lt: end } },
      ],
    },
    include: { rawItem: true, assets: { orderBy: { createdAt: "desc" } } },
    orderBy: { updatedAt: "desc" },
    take: 120,
  });
  return drafts.filter(isPublished);
}

/**
 * Farklı konulardan, kalite skoru en yüksek haberleri sırayla seçer.
 * Aynı konu (topicHint) veya çok benzer başlık ikinci kez alınmaz.
 */
export function pickDistinct(candidates: BulletinDraft[], count: number, exclude: BulletinDraft[] = []) {
  const sorted = [...candidates].sort((a, b) => {
    const diff = (b.rawItem?.qualityScore || 0) - (a.rawItem?.qualityScore || 0);
    return diff !== 0 ? diff : b.updatedAt.getTime() - a.updatedAt.getTime();
  });
  const picked: BulletinDraft[] = [];
  const usedTopics = new Set(exclude.map(topicKey));
  const usedTitles = exclude.map((item) => tokens(item.title));
  const usedIds = new Set(exclude.map((item) => item.id));
  for (const draft of sorted) {
    if (picked.length >= count) break;
    if (usedIds.has(draft.id)) continue;
    const key = topicKey(draft);
    if (usedTopics.has(key)) continue;
    const titleTokens = tokens(draft.title);
    if (usedTitles.some((used) => jaccard(used, titleTokens) >= 0.5)) continue;
    picked.push(draft);
    usedTopics.add(key);
    usedTitles.push(titleTokens);
    usedIds.add(draft.id);
  }
  return picked;
}

/** Bültende kullanılabilecek tüm adaylar (bugün + önceki gün), kaliteye göre. */
export async function bulletinCandidates(workspaceId: string, date: string) {
  const [today, yesterday] = await Promise.all([
    publishedDraftsOn(workspaceId, date),
    publishedDraftsOn(workspaceId, previousDate(date)),
  ]);
  const seen = new Set<string>();
  const merged: BulletinDraft[] = [];
  for (const draft of [...today, ...yesterday]) {
    if (seen.has(draft.id)) continue;
    seen.add(draft.id);
    merged.push(draft);
  }
  return { today, yesterday: yesterday.filter((item) => !today.some((t) => t.id === item.id)), all: merged };
}

export async function selectBulletinDrafts(workspaceId: string, date: string, count: number): Promise<SelectResult> {
  const { today, yesterday, all } = await bulletinCandidates(workspaceId, date);
  const picked = pickDistinct(today, count);
  let fromPreviousDay = 0;
  if (picked.length < count) {
    const extra = pickDistinct(yesterday, count - picked.length, picked);
    fromPreviousDay = extra.length;
    picked.push(...extra);
  }
  if (picked.length < count) {
    return {
      ok: false,
      reason: `Bugün bülten için yeterli haber yok (${picked.length}/${count}). Önceki gün de tarandı.`,
      found: picked.length,
      candidates: all,
    };
  }
  return { ok: true, drafts: picked, fromPreviousDay };
}

export async function loadDraftsByIds(ids: string[]): Promise<BulletinDraft[]> {
  if (!ids.length) return [];
  const rows = await prisma.draft.findMany({
    where: { id: { in: ids } },
    include: { rawItem: true, assets: { orderBy: { createdAt: "desc" } } },
  });
  return ids.map((id) => rows.find((row) => row.id === id)).filter((row): row is BulletinDraft => Boolean(row));
}
