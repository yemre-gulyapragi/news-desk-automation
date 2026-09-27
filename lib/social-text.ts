/**
 * Sosyal medya metinleri: site başlığı düz kalır, sosyal medyada haber türüne göre emoji + vurucu
 * başlık (hook) ve platforma göre farklı şablon kullanılır. Emoji ve şablon kodda; model yalnızca
 * parçaları (tür, hook, yer, olay, detay, son durum) yazar. Hook haberde geçmeyen sayı/isim içerirse
 * düz başlığa döner: merak uyandır ama yanıltma.
 */

export const EVENT_TYPES = [
  "son_dakika",
  "kaza",
  "asayis",
  "hava",
  "belediye",
  "ekonomi",
  "saglik",
  "egitim",
  "spor",
  "kultur",
  "ilginc",
  "diger",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const EVENT_EMOJI: Record<EventType, string> = {
  son_dakika: "🚨",
  kaza: "🚨",
  asayis: "🚔",
  hava: "🌧️",
  belediye: "🏛️",
  ekonomi: "💰",
  saglik: "🏥",
  egitim: "🎓",
  spor: "⚽",
  kultur: "🎭",
  ilginc: "😳",
  diger: "📰",
};

export const EVENT_LABEL: Record<EventType, string> = {
  son_dakika: "SON DAKİKA",
  kaza: "KAZA",
  asayis: "ASAYİŞ",
  hava: "HAVA DURUMU",
  belediye: "BELEDİYE",
  ekonomi: "EKONOMİ",
  saglik: "SAĞLIK",
  egitim: "EĞİTİM",
  spor: "SPOR",
  kultur: "KÜLTÜR SANAT",
  ilginc: "İLGİNÇ",
  diger: "HABER",
};

const STATUS_EMOJI = /yaralı|hastane/i;

export function normalizeEventType(raw: unknown): EventType {
  const text = String(raw || "")
    .toLocaleLowerCase("tr-TR")
    .replace(/[^a-zçğıöşü_]/g, "")
    .replace(/ı/g, "i")
    .replace(/ş/g, "s")
    .replace(/ğ/g, "g")
    .replace(/ç/g, "c")
    .replace(/ö/g, "o")
    .replace(/ü/g, "u");
  const aliases: Record<string, EventType> = {
    sondakika: "son_dakika",
    son_dakika: "son_dakika",
    kaza: "kaza",
    trafik: "kaza",
    asayis: "asayis",
    polis: "asayis",
    adliye: "asayis",
    hava: "hava",
    meteoroloji: "hava",
    belediye: "belediye",
    yerelyonetim: "belediye",
    ekonomi: "ekonomi",
    fiyat: "ekonomi",
    tarim: "ekonomi",
    saglik: "saglik",
    egitim: "egitim",
    spor: "spor",
    kultur: "kultur",
    sanat: "kultur",
    ilginc: "ilginc",
    diger: "diger",
  };
  return aliases[text] || "diger";
}

export function upperTr(value: string) {
  return value.toLocaleUpperCase("tr-TR");
}

function tidy(value: unknown) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Hook'taki sayılar ve büyük harfle başlayan özel adlar haberde geçmeli. */
export function hookGrounded(hook: string, corpus: string) {
  const text = corpus.toLocaleLowerCase("tr-TR");
  const numbers = hook.match(/\d+/g) || [];
  if (numbers.some((n) => !text.includes(n))) return false;
  const names = (hook.match(/\b[A-ZÇĞİÖŞÜ][a-zçğıöşü]{3,}\b/g) || []).filter(
    (word) => !/^(Şanlıurfa|Urfa|Urfada|Urfalı)$/i.test(word),
  );
  return names.every((name) => text.includes(name.toLocaleLowerCase("tr-TR")));
}

/** Vurucu başlığı temizler, sınırlar ve büyük harfe çevirir; yersizse düz başlığa döner. */
export function buildHook(rawHook: unknown, title: string, corpus: string, max = 64) {
  let hook = tidy(rawHook).replace(/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\s]+/u, "");
  if (!hook || hook.length > max + 20 || !hookGrounded(hook, `${title}\n${corpus}`)) hook = title;
  hook = hook.replace(/[.:;,]+$/g, "");
  if (hook.length > max) {
    const cut = hook.slice(0, max);
    hook = cut.slice(0, cut.lastIndexOf(" ") > 20 ? cut.lastIndexOf(" ") : max).replace(/[,;:]$/, "");
  }
  return upperTr(hook);
}

export type SocialParts = {
  eventType: EventType;
  hook: string;
  place: string;
  lead: string;
  detail: string;
  status: string;
  host: string;
  brand: string;
};

function sentence(value: string) {
  const text = tidy(value);
  if (!text) return "";
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

/** Kart üzerindeki yazı: vurucu başlık varsa o (SON DAKİKA | ...), yoksa haberin standart başlığı olduğu gibi. */
export function cardTitle(eventType: string, hook: string, title: string) {
  const text = hook.trim();
  if (!text) return title;
  return normalizeEventType(eventType) === "son_dakika" && !/^son dakika/i.test(text) ? `SON DAKİKA | ${text}` : text;
}

export function composeSocialCaptions(parts: SocialParts) {
  const emoji = EVENT_EMOJI[parts.eventType];
  const headline = parts.eventType === "son_dakika" && !/^SON DAKİKA/.test(parts.hook) ? `SON DAKİKA | ${parts.hook}` : parts.hook;
  const lead = sentence(parts.lead);
  const detail = sentence(parts.detail);
  const status = sentence(parts.status);
  const place = tidy(parts.place);
  const host = parts.host || "ornekhaber.com";
  const brand = parts.brand || "Örnek Haber";

  const instagram = [
    `${emoji} ${headline}`,
    place ? `📍 ${place}` : "",
    lead,
    detail && detail !== lead ? detail : "",
    status ? `${STATUS_EMOJI.test(status) ? "🚑 " : ""}${status}` : "",
    `📌 Ayrıntılar: ${host}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const facebook = [
    `${emoji} ${headline}`,
    lead,
    detail && detail !== lead ? detail : "",
    status,
    `👉 Gelişmeler ${brand}'de.`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const xHead = `${emoji} ${parts.hook.charAt(0)}${parts.hook.slice(1).toLocaleLowerCase("tr-TR")}`;
  const x = [xHead, lead, `📹 Detaylar ve görüntüler: ${host}`].filter(Boolean).join("\n\n");

  return { captionInstagram: instagram.slice(0, 2200), captionFacebook: facebook.slice(0, 5000), captionX: x.slice(0, 240) };
}
