import type { Source, Workspace } from "@prisma/client";

const CLICKBAIT = /şok gelişme|inanılmaz|bunu görün|kanıtlandı|ifşa edildi|!!!|\?{2,}|sızdırıldı/i;
const PROMO = /sponsor|reklam|indirim kodu|affiliate|hemen al|bahis oyna/i;
const SPAM_TOPIC = /bahis|kumar|iddaa|casino|porno|yetişkin film|bahis site/i;
const URFA_LOCAL =
  /şanl[ıi]urfa|\burfa\b|eyyübiye|haliliye|karaköprü|siverek|viranşehir|birecik|suruç|akçakale|harran|ceylanpınar|halfeti|hilvan|bozova|gap tar[ıi]m|bal[ıi]kl[ıi]göl|şanl[ıi]urfaspor|urfaset|vali .*urfa|urfa büyükşehir/i;
const REMOTE_FILLER =
  /nasa|hollywood|premier lig|uefa|bundesliga|elon musk|bitcoin|kripto|netflix dizi|kore dizi|ingiltere kral|abd başkan|white house|ukrayna.*rusya/i;

export function thresholdValue(level: string): number {
  if (level === "siki") return 70;
  if (level === "genis") return 45;
  return 55;
}

function splitList(value: string): string[] {
  return value
    .split(/[,;\n]+/)
    .map((part) => part.trim().toLocaleLowerCase("tr-TR"))
    .filter(Boolean);
}

function hoursAgo(date: Date | null): number | null {
  if (!date || Number.isNaN(date.getTime())) return null;
  return (Date.now() - date.getTime()) / 36e5;
}

export function makeDedupeKey(title: string, url: string): string {
  const host = (() => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return "unknown";
    }
  })();
  const normalized = title
    .toLocaleLowerCase("tr-TR")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${host}::${normalized.slice(0, 160)}`;
}

export function isUrfaLocal(text: string) {
  return URFA_LOCAL.test(text.toLocaleLowerCase("tr-TR"));
}

export function isJunkFeedTitle(title: string) {
  return /^(google\s*(news|haberler)|ba[sş]l[iı]ks[iı]z)$/i.test(title.trim());
}

export function scoreItem(input: {
  workspace: Workspace;
  source: Source;
  title: string;
  content: string;
  publishedAt: Date | null;
}): number {
  if (input.source.trust === "blocked") return 0;
  if (isJunkFeedTitle(input.title)) return 0;

  let score = 38;
  const title = input.title.toLocaleLowerCase("tr-TR");
  const text = `${input.title}\n${input.content}`.toLocaleLowerCase("tr-TR");
  const localTitle = isUrfaLocal(input.title);
  const localBody = isUrfaLocal(text);

  if (input.source.trust === "primary") score += 26;
  if (input.source.trust === "secondary") score += 12;

  if (localTitle) score += 18;
  else if (localBody) score += 8;
  else score -= 24;

  if (REMOTE_FILLER.test(text) && !localBody) score -= 16;

  const topics = splitList(input.workspace.topics);
  const hits = topics.filter((topic) => text.includes(topic));
  if (topics.length === 0) score += localBody ? 6 : 0;
  else score += Math.min(20, hits.length * 6);
  if (topics.length > 0 && hits.length === 0 && !localBody) score -= 12;

  if (SPAM_TOPIC.test(text)) score -= 40;

  const age = hoursAgo(input.publishedAt);
  if (age === null) score += 4;
  else if (age < 24) score += 18;
  else if (age < 72) score += 10;
  else if (age < 168) score += 4;
  else score -= 6;

  if (CLICKBAIT.test(input.title)) score -= 8;
  if (PROMO.test(text)) score -= 16;
  const social = input.source.type === "social_url" || /instagram|facebook|x/.test(input.source.platform);
  if (social) {
    if (input.content.trim().length < 40) score -= 16;
  } else if (input.content.trim().length < 180) {
    score -= 10;
  }
  if (input.content.trim().length > 500) score += 4;

  return Math.max(0, Math.min(100, Math.round(score)));
}
