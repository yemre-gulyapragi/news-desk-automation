import OpenAI from "openai";
import type { Workspace } from "@prisma/client";
import type { BulletinDraft } from "@/lib/bulletin/select";
import { turkishLongDate } from "@/lib/bulletin/time";
import { siteHost, withIdentityDefaults } from "@/lib/prompt";
import { recordUsage, tokenCost } from "@/lib/usage";
import type { AiRuntime } from "@/lib/workspace";

export type BulletinScriptItem = {
  draftId: string;
  headline: string;
  line1: string;
  line2: string;
};

export type BulletinScript = {
  intro: string;
  items: BulletinScriptItem[];
  outro: string;
};

export type ScriptSegment = {
  kind: "intro" | "item" | "outro";
  index: number;
  draftId: string;
  text: string;
};

const MAX_WORDS_PER_ITEM = 18;
const MIN_WORDS_PER_ITEM = 9;
/** Edge TTS (+%10) ile bölüm araları dahil ölçülen ortalama okuma hızı. */
const WORDS_PER_SECOND = 1.55;

export function wordCount(text: string) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Hedef süreye sığmak için haber başına kelime sınırı (giriş/kapanış düşülmüş). */
export function itemWordBudget(workspace: Workspace, date: string, count: number) {
  const fixed = wordCount(bulletinIntro(workspace, date)) + wordCount(bulletinOutro(workspace));
  const total = (workspace.bulletinDurationSec || 45) * WORDS_PER_SECOND - fixed;
  return Math.max(MIN_WORDS_PER_ITEM, Math.min(MAX_WORDS_PER_ITEM, Math.floor(total / Math.max(1, count))));
}

function brandName(workspace: Workspace) {
  return withIdentityDefaults(workspace).brand;
}

export function bulletinIntro(workspace: Workspace, date: string) {
  return `İyi akşamlar, ${brandName(workspace)} akşam bülteni, ${turkishLongDate(date)}.`;
}

export function bulletinOutro(workspace: Workspace) {
  const host = siteHost(workspace.siteUrl || "");
  return host ? `Detaylar ${host} sitesinde, iyi akşamlar.` : "Detaylar sitemizde, iyi akşamlar.";
}

function firstSentence(text: string) {
  const clean = text.replace(/\s+/g, " ").trim();
  const match = /^(.+?[.!?])(\s|$)/.exec(clean);
  return (match ? match[1] : clean).trim();
}

function clampWords(text: string, max: number) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= max) return words.join(" ");
  return `${words.slice(0, max).join(" ").replace(/[,;:]$/, "")}.`;
}

function trimDangling(text: string) {
  return text.replace(/\s*[-–—:;,|]+\s*$/g, "").trim();
}

function shortHeadline(title: string) {
  return trimDangling(clampWords(trimDangling(title.replace(/\s+/g, " ")), 8).replace(/\.$/, ""));
}

const PROPER_SUFFIX =
  /(^|\s)([A-ZÇĞİÖŞÜ][a-zçğıöşü]+) (n?d[ae](?:ki|n)?|n?t[ae]n?|[nsy]?[ıiuü]n?|n[ıiuü]n|y?[ae]|y[ıiuü]|y?l[ae])(?=[\s.,!?;:]|$)/g;
/** Aynı zamanda bağımsız sözcük olabilen ekler ("Polis de geldi", "ya da"). */
const AMBIGUOUS_SUFFIX = new Set(["de", "da", "ya", "ye", "a", "e"]);

/**
 * Model kesme işaretini atlarsa özel isimden sonra ayrı kalan eki geri bitiştirir ("Konya ya" → "Konya'ya").
 * knownNames (iş akışının yer adları) cümle başında da birleştirilir.
 */
export function joinProperSuffixes(text: string, knownNames: Set<string> = new Set()) {
  return text.replace(PROPER_SUFFIX, (match, lead: string, name: string, suffix: string, offset: number, whole: string) => {
    if (AMBIGUOUS_SUFFIX.has(suffix) && !knownNames.has(name.toLocaleLowerCase("tr-TR"))) {
      const before = whole.slice(0, offset + lead.length).trimEnd();
      const sentenceStart = !before || /[.!?]$/.test(before);
      const yaDa = /^ d[ae](?=[\s.,!?;:]|$)/.test(whole.slice(offset + match.length));
      if (sentenceStart || yaDa) return match;
    }
    return `${lead}${name}'${suffix}`;
  });
}

function ensureSentence(text: string) {
  const clean = text.replace(/\s+/g, " ").trim().replace(/\s*[-–—:;,|]+\s*\.?$/, "");
  if (!clean) return "";
  return /[.!?…]$/.test(clean) ? clean : `${clean}.`;
}

export function fallbackItem(draft: BulletinDraft, budget = MAX_WORDS_PER_ITEM): BulletinScriptItem {
  const line1 = ensureSentence(trimDangling(clampWords(trimDangling(draft.title), Math.ceil(budget / 2)).replace(/\.$/, "")));
  const remaining = Math.max(4, budget - wordCount(line1));
  const detail = firstSentence(draft.summary || draft.body || "");
  const line2 = ensureSentence(clampWords(detail, remaining));
  return { draftId: draft.id, headline: shortHeadline(draft.title), line1, line2 };
}

export function normalizeItem(
  draft: BulletinDraft,
  item: Partial<BulletinScriptItem> | undefined,
  budget = MAX_WORDS_PER_ITEM,
): BulletinScriptItem {
  const fallback = fallbackItem(draft, budget);
  let line1 = ensureSentence(String(item?.line1 || "")) || fallback.line1;
  let line2 = ensureSentence(String(item?.line2 || "")) || fallback.line2;
  if (wordCount(line1) + wordCount(line2) > budget + 3) {
    line1 = ensureSentence(clampWords(line1, Math.ceil(budget * 0.55)));
    line2 = ensureSentence(clampWords(line2, Math.max(4, budget + 1 - wordCount(line1))));
  }
  const headline = trimDangling(String(item?.headline || "")) || fallback.headline;
  return { draftId: draft.id, headline: trimDangling(clampWords(headline, 9).replace(/\.$/, "")), line1, line2 };
}

export function scriptSegments(script: BulletinScript): ScriptSegment[] {
  return [
    { kind: "intro", index: -1, draftId: "", text: script.intro },
    ...script.items.map((item, index) => ({
      kind: "item" as const,
      index,
      draftId: item.draftId,
      text: `${item.line1} ${item.line2}`.replace(/\s+/g, " ").trim(),
    })),
    { kind: "outro", index: -1, draftId: "", text: script.outro },
  ];
}

export function scriptToText(script: BulletinScript) {
  return scriptSegments(script)
    .map((segment) => segment.text)
    .join("\n");
}

export function parseScript(raw: string): BulletinScript | null {
  try {
    const data = JSON.parse(raw || "{}") as Partial<BulletinScript>;
    if (!data || !Array.isArray(data.items)) return null;
    return {
      intro: String(data.intro || ""),
      outro: String(data.outro || ""),
      items: data.items.map((item) => ({
        draftId: String(item?.draftId || ""),
        headline: String(item?.headline || ""),
        line1: String(item?.line1 || ""),
        line2: String(item?.line2 || ""),
      })),
    };
  } catch {
    return null;
  }
}

function systemPrompt(workspace: Workspace, durationSec: number, budget: number) {
  const brand = brandName(workspace);
  const perItem = Math.round(budget / WORDS_PER_SECOND);
  return `Sen ${brand} akşam video bülteninin metin yazarısın. Bülten ${durationSec} saniyelik dikey videodur; her haber yaklaşık ${perItem} saniye seslendirilir.

Kesin kurallar:
1. Her haber için tam iki kısa cümle yaz: line1 manşet cümlesi, line2 tek çarpıcı detay (rakam, isim, yer). İkisi toplam ${Math.max(6, budget - 3)}-${budget} kelime; bu sınırı asla aşma. Her cümle yüklemiyle biten tam cümle olsun.
2. Konuşma dili, sade, net; spiker sesli okur. Kısaltma, parantez, çift tırnak, emoji, link yok.
2a. Özel isme gelen eki mutlaka kesme işaretiyle bitişik yaz: Viranşehir'de, Konya'ya, Memili'nin. "Konya ya" gibi ayrı yazma.
3. Sayıları rakamla yaz (35 milyon, 12 kişi). Yabancı kelime yerine Türkçesini kullan.
4. headline: ekranda görünecek manşet, en fazla 8 kelime, nokta yok.
5. Uydurma, yorum, abartı yok; yalnızca verilen haberdeki bilgi.
6. draftId değerini aynen koru, sırayı değiştirme, haber ekleme/çıkarma yapma.
7. Cevabın yalnızca tek JSON nesnesi.

JSON:
{"items":[{"draftId":"","headline":"","line1":"","line2":""}]}`;
}

function userPrompt(drafts: BulletinDraft[]) {
  return drafts
    .map(
      (draft, index) =>
        `HABER ${index + 1}\ndraftId: ${draft.id}\nBaşlık: ${draft.title}\nSpot: ${draft.summary}\nMetin: ${(draft.body || "").replace(/\s+/g, " ").slice(0, 900)}`,
    )
    .join("\n\n");
}

export async function buildBulletinScript(input: {
  workspace: Workspace;
  drafts: BulletinDraft[];
  runtime: AiRuntime;
  date: string;
}): Promise<{ script: BulletinScript; provider: "ai" | "fallback"; warning: string }> {
  const intro = bulletinIntro(input.workspace, input.date);
  const outro = bulletinOutro(input.workspace);
  const budget = itemWordBudget(input.workspace, input.date, input.drafts.length);
  const fallback: BulletinScript = { intro, items: input.drafts.map((draft) => fallbackItem(draft, budget)), outro };

  if (!input.runtime.openaiApiKey.trim()) {
    return { script: fallback, provider: "fallback", warning: "Yapay zeka anahtarı yok; metin başlık ve spottan üretildi." };
  }

  const client = new OpenAI({
    apiKey: input.runtime.openaiApiKey,
    ...(input.runtime.openaiBaseUrl.trim() ? { baseURL: input.runtime.openaiBaseUrl.trim() } : {}),
  });
  const model = input.runtime.openaiModel || "gpt-4o-mini";
  const messages = [
    { role: "system" as const, content: systemPrompt(input.workspace, input.workspace.bulletinDurationSec || 45, budget) },
    { role: "user" as const, content: userPrompt(input.drafts) },
  ];

  let completion;
  try {
    try {
      completion = await client.chat.completions.create({
        model,
        temperature: 0.3,
        response_format: { type: "json_object" },
        messages,
      });
    } catch {
      completion = await client.chat.completions.create({ model, temperature: 0.3, messages });
    }
  } catch (error) {
    return {
      script: fallback,
      provider: "fallback",
      warning: `Yapay zeka metni alınamadı (${error instanceof Error ? error.message : "hata"}); yedek metin kullanıldı.`,
    };
  }

  const usage = completion.usage;
  if (usage && input.runtime.providerId) {
    await recordUsage({
      workspaceId: input.runtime.workspaceId,
      providerId: input.runtime.providerId,
      kind: "bulletin",
      model,
      inputTokens: usage.prompt_tokens || 0,
      outputTokens: usage.completion_tokens || 0,
      costUsd: tokenCost(
        usage.prompt_tokens || 0,
        usage.completion_tokens || 0,
        input.runtime.inputUsdPer1M,
        input.runtime.outputUsdPer1M,
      ),
    }).catch(() => undefined);
  }

  const parsed = parseScript(completion.choices[0]?.message?.content || "{}");
  if (!parsed) {
    return { script: fallback, provider: "fallback", warning: "Yapay zeka çıktısı okunamadı; yedek metin kullanıldı." };
  }
  const knownNames = new Set(
    input.workspace.topics
      .split(",")
      .map((name) => name.trim().toLocaleLowerCase("tr-TR"))
      .filter(Boolean),
  );
  const items = input.drafts.map((draft, index) => {
    const match = parsed.items.find((item) => item.draftId === draft.id) || parsed.items[index];
    const item = normalizeItem(draft, match, budget);
    return {
      ...item,
      line1: joinProperSuffixes(item.line1, knownNames),
      line2: joinProperSuffixes(item.line2, knownNames),
    };
  });
  return { script: { intro, items, outro }, provider: "ai", warning: "" };
}
