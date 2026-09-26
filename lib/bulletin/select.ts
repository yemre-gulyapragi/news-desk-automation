import type { Draft, DraftAsset, RawItem } from "@prisma/client";
import { prisma } from "@/lib/db";
import { istanbulDayRange, previousDate } from "@/lib/bulletin/time";
import { isSocialPhotoAsset } from "@/lib/images";
import { isVideoAsset } from "@/lib/video";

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
      .replace(/['’][a-zçğıöşü]+/gi, "")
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

/** Aynı olay ya da aynı kişinin iki ayrı açıklaması: çok benzer veya en az 3 ortak kelime. */
function similarTitles(a: Set<string>, b: Set<string>) {
  const score = jaccard(a, b);
  if (score >= 0.5) return true;
  let common = 0;
  for (const word of a) if (b.has(word)) common += 1;
  return common >= 3 && score >= 0.25;
}

function personKey(draft: { personName: string }) {
  return draft.personName.trim().toLocaleLowerCase("tr-TR");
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

/** Bülten için anlamsız, liste türü rutin içerikler. */
const ROUTINE_TITLE = /cenaze ilan|vefat eden|namaz vakit|nöbetçi eczane|güncel akaryakıt fiyat|altın fiyat|döviz kur/i;

function mediaRank(draft: BulletinDraft) {
  if (draft.assets.some((item) => isVideoAsset(item) && !/Ornek (hikaye|video)/i.test(item.reason))) return 2;
  if (draft.assets.some(isSocialPhotoAsset)) return 1;
  return 0;
}

/**
 * Yayınlanmış haber yetmezse: o gün gelen, reddedilmemiş taslaklar.
 * Orijinal videosu olan, sonra orijinal fotoğrafı olan önce gelir. Bülten yine onaydan geçer.
 */
async function unpublishedDraftsOn(workspaceId: string, date: string) {
  const { start, end } = istanbulDayRange(date);
  const drafts = await prisma.draft.findMany({
    where: {
      workspaceId,
      status: { in: ["pending", "edited", "ready", "publishing"] },
      rejectReason: "",
      createdAt: { gte: start, lt: end },
    },
    include: { rawItem: true, assets: { orderBy: { createdAt: "desc" } } },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return drafts.filter((draft) => !isPublished(draft) && !ROUTINE_TITLE.test(draft.title));
}

/**
 * Farklı konulardan, kalite skoru en yüksek haberleri sırayla seçer.
 * Aynı konu (topicHint) veya çok benzer başlık ikinci kez alınmaz.
 */
export function pickDistinct(candidates: BulletinDraft[], count: number, exclude: BulletinDraft[] = []) {
  const sorted = [...candidates].sort((a, b) => {
    const diff = (b.rawItem?.qualityScore || 0) - (a.rawItem?.qualityScore || 0);
    if (diff !== 0) return diff;
    const media = mediaRank(b) - mediaRank(a);
    return media !== 0 ? media : b.updatedAt.getTime() - a.updatedAt.getTime();
  });
  const picked: BulletinDraft[] = [];
  const usedTopics = new Set(exclude.map(topicKey));
  const usedTitles = exclude.map((item) => tokens(item.title));
  const usedIds = new Set(exclude.map((item) => item.id));
  const usedPeople = new Set(exclude.map(personKey).filter(Boolean));
  for (const draft of sorted) {
    if (picked.length >= count) break;
    if (usedIds.has(draft.id)) continue;
    const key = topicKey(draft);
    if (usedTopics.has(key)) continue;
    const person = personKey(draft);
    if (person && usedPeople.has(person)) continue;
    const titleTokens = tokens(draft.title);
    if (usedTitles.some((used) => similarTitles(used, titleTokens))) continue;
    picked.push(draft);
    usedTopics.add(key);
    usedTitles.push(titleTokens);
    usedIds.add(draft.id);
    if (person) usedPeople.add(person);
  }
  return picked;
}

/**
 * Bültende kullanılabilecek adaylar, öncelik sırasıyla gruplar halinde:
 * bugün yayınlanan, bugünün taslakları, dün yayınlanan, dünün taslakları.
 */
export async function bulletinCandidates(workspaceId: string, date: string) {
  const prev = previousDate(date);
  const [today, todayDrafts, yesterday, yesterdayDrafts] = await Promise.all([
    publishedDraftsOn(workspaceId, date),
    unpublishedDraftsOn(workspaceId, date),
    publishedDraftsOn(workspaceId, prev),
    unpublishedDraftsOn(workspaceId, prev),
  ]);
  const seen = new Set<string>();
  const groups = [today, todayDrafts, yesterday, yesterdayDrafts].map((group) =>
    group.filter((draft) => {
      if (seen.has(draft.id)) return false;
      seen.add(draft.id);
      return true;
    }),
  );
  return { groups, previousDayGroups: 2, all: groups.flat() };
}

export async function selectBulletinDrafts(workspaceId: string, date: string, count: number): Promise<SelectResult> {
  const { groups, previousDayGroups, all } = await bulletinCandidates(workspaceId, date);
  const picked: BulletinDraft[] = [];
  let fromPreviousDay = 0;
  groups.forEach((group, index) => {
    if (picked.length >= count) return;
    const extra = pickDistinct(group, count - picked.length, picked);
    if (index >= previousDayGroups) fromPreviousDay += extra.length;
    picked.push(...extra);
  });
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
