import OpenAI from "openai";
import type { AiRuntime } from "@/lib/workspace";

export type RemoteImage = {
  url: string;
  title: string;
  source: "openverse" | "wikimedia";
};

const UA = { "User-Agent": "YayinMasasi/1.0 (news desk; local)" };

function fallbackQueries(title: string, topicHint: string) {
  const base = (topicHint || title).replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  return [base, `${base} news photo`, title].filter((item, i, all) => item && all.indexOf(item) === i).slice(0, 3);
}

export async function suggestImageQueries(input: {
  title: string;
  summary: string;
  topicHint: string;
  settings: AiRuntime;
}): Promise<string[]> {
  const fallback = fallbackQueries(input.title, input.topicHint);
  if (!input.settings.openaiApiKey.trim()) return fallback;

  try {
    const client = new OpenAI({
      apiKey: input.settings.openaiApiKey,
      ...(input.settings.openaiBaseUrl.trim() ? { baseURL: input.settings.openaiBaseUrl.trim() } : {}),
    });
    const completion = await client.chat.completions.create({
      model: input.settings.openaiModel || "gpt-4o-mini",
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content:
            "Haber kapağı için telifsiz stok arama sorgusu yaz. Sadece JSON: {\"queries\":[\"...\",\"...\"]}. 2-4 kısa İngilizce sorgu. Konuya birebir uysun. Ağaç, dağ, göl, manzara, orman YASAK (haber tabiat değilse). Dışişleri/saldırı: ministry building, diplomacy, press conference. Sağlık: hospital, headache. Ünlü yüz, logo, yazı isteme.",
        },
        {
          role: "user",
          content: `Başlık: ${input.title}\nSpot: ${input.summary}\nKonu: ${input.topicHint || input.title}`,
        },
      ],
    });
    const raw = completion.choices[0]?.message?.content || "{}";
    const json = raw.match(/\{[\s\S]*\}/)?.[0] || raw;
    const parsed = JSON.parse(json) as { queries?: string[] };
    const queries = (parsed.queries || []).map((item) => item.trim()).filter(Boolean);
    return queries.length ? [...queries, ...fallback].slice(0, 5) : fallback;
  } catch {
    return fallback;
  }
}

export async function searchOpenverse(query: string): Promise<RemoteImage[]> {
  const url = new URL("https://api.openverse.org/v1/images/");
  url.searchParams.set("q", query);
  url.searchParams.set("page_size", "8");
  url.searchParams.set("license", "cc0,by,by-sa");
  url.searchParams.set("mature", "false");
  const response = await fetch(url, { headers: UA });
  if (!response.ok) return [];
  const data = (await response.json()) as {
    results?: { url?: string; thumbnail?: string; title?: string; width?: number }[];
  };
  const images: RemoteImage[] = [];
  for (const item of data.results || []) {
    const file = item.url || item.thumbnail || "";
    if (!file || /\.svg(\?|$)/i.test(file)) continue;
    images.push({ url: file, title: item.title || query, source: "openverse" });
  }
  return images;
}

export async function searchWikimedia(query: string): Promise<RemoteImage[]> {
  const api = new URL("https://commons.wikimedia.org/w/api.php");
  api.searchParams.set("action", "query");
  api.searchParams.set("format", "json");
  api.searchParams.set("origin", "*");
  api.searchParams.set("generator", "search");
  api.searchParams.set("gsrsearch", query);
  api.searchParams.set("gsrnamespace", "6");
  api.searchParams.set("gsrlimit", "8");
  api.searchParams.set("prop", "imageinfo");
  api.searchParams.set("iiprop", "url|mime");
  api.searchParams.set("iiurlwidth", "1400");
  const response = await fetch(api, { headers: UA });
  if (!response.ok) return [];
  const data = (await response.json()) as {
    query?: { pages?: Record<string, { title: string; imageinfo?: { url?: string; thumburl?: string; mime?: string }[] }> };
  };
  const images: RemoteImage[] = [];
  for (const page of Object.values(data.query?.pages || {})) {
    const info = page.imageinfo?.[0];
    const file = info?.thumburl || info?.url || "";
    const mime = info?.mime || "";
    if (!file || !mime.startsWith("image/") || mime.includes("svg")) continue;
    images.push({ url: file, title: page.title, source: "wikimedia" });
  }
  return images;
}

const MANZARA = /mountain|landscape|forest|tree|lake|highland|valley|sunset|sunrise|isle of skye|waterfall|meadow|hillside|dag |orman|manzara|gol /i;
const TABIT_KONU = /orman|agac|park|tabiat|doga|hasat|tarla|yagis|sel|dag /i;

function manzaraMi(item: RemoteImage) {
  return MANZARA.test(`${item.title} ${item.url}`);
}

export async function findFreeImage(queries: string[], topic = ""): Promise<RemoteImage | null> {
  const tabiatIzin = TABIT_KONU.test(topic);
  for (const query of queries) {
    const adaylar = [
      ...(await searchOpenverse(query).catch(() => [])),
      ...(await searchWikimedia(query).catch(() => [])),
    ];
    const uygun = tabiatIzin ? adaylar : adaylar.filter((item) => !manzaraMi(item));
    if (uygun[0]) return uygun[0];
  }
  return null;
}
