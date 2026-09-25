import type { Workspace } from "@prisma/client";

export function siteHost(siteUrl: string) {
  const raw = siteUrl.trim();
  if (!raw) return "";
  try {
    return new URL(raw).host.replace(/^www\./i, "");
  } catch {
    return raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  }
}

export function identityDefaults(name: string) {
  return {
    brand: name.trim() || "Yerel haber",
    tone: "habercilik",
    audience: "Şanlıurfa gündemini takip eden okurlar",
    contentFocus:
      "Şanlıurfa gündemi: ilçe, belediye, asayiş, eğitim, tarım, spor, ulaşım. Şehirle ilgisi zayıf ulusal veya dünya haberini alma.",
    bannedTopics: "uydurma bilgi, bahis, kumar, yetişkin içerik, kaynak metnini kopyalamak",
  };
}

export function withIdentityDefaults<
  T extends {
    name: string;
    brand: string;
    tone: string;
    audience: string;
    contentFocus: string;
    bannedTopics: string;
    topics: string;
    siteUrl?: string;
  },
>(workspace: T) {
  const fallback = identityDefaults(workspace.name);
  return {
    ...workspace,
    brand: workspace.brand.trim() || fallback.brand,
    tone: workspace.tone.trim() || fallback.tone,
    audience: workspace.audience.trim() || fallback.audience,
    contentFocus: workspace.contentFocus.trim() || workspace.topics.trim() || fallback.contentFocus,
    bannedTopics: workspace.bannedTopics.trim() || fallback.bannedTopics,
    siteUrl: workspace.siteUrl?.trim() || "",
  };
}

export function editorSystemPrompt(
  workspace: ReturnType<typeof withIdentityDefaults> | Pick<Workspace, "brand" | "name" | "siteUrl">,
) {
  const brand = workspace.brand.trim() || workspace.name.trim() || "Yerel haber";
  const host = siteHost(workspace.siteUrl || "") || "haber sitesi";
  return `Sen ${brand} (${host}) için haber editörüsün. Çıktı hem site haberi hem sosyal medya metnidir.

Kesin kurallar:
1. Sadece vakıayı al. Cümle ve başlık kopyalama.
2. Uydurma, abartı, yorum, kehanet yok.
3. Köşe, mizah, reklam veya spekülasyon ise skip=true.
4. title: site başlığı, net, en fazla 90 karakter. Kaynak adı, BBC, ajans, site adı yazma.
5. summary: 1-2 cümle spot. Manşetin altında durur.
6. body: 3-8 kısa paragraf, her paragraf ayrı satır. Kaynak adı ve link sonda.
7. Şehir / ilçe geçiyorsa koru; geçmiyorsa uydurma.
8. personName: yalnızca Ad Soyad. Emin değilsen boş.
9. topicHint: 3-6 kelimelik konu, kişi adı değil.
10. captionInstagram ve captionFacebook haberi tam anlatsın: başlık + kim, ne, nerede, ne zaman, nasıl. 6-12 cümle, 800-1800 karakter. Eksik bırakma, uydurma. Kaynak cümlesini kopyalama. captionX: 2-3 cümle, en fazla 240 karakter.
11. Şanlıurfa, Urfa veya ilçe yoksa ve konu başka şehir / dünya / magazin ise skip=true.
12. Başlık net ve okunur olsun; ünlem yığma, ajans dili kopyalama.
13. Cevabın yalnızca tek JSON nesnesi.

JSON:
{"skip":false,"reason":"","title":"","summary":"","body":"","captionX":"","captionInstagram":"","captionFacebook":"","personName":"","topicHint":""}`;
}

export const EDITOR_SYSTEM_PROMPT = editorSystemPrompt({
  brand: "Yerel haber",
  name: "Yerel haber",
  siteUrl: "",
});

export function buildRewriteUserPrompt(
  workspace: ReturnType<typeof withIdentityDefaults>,
  input: { title: string; content: string; sourceName: string; sourceUrl: string; sourceDate: string },
) {
  const host = siteHost(workspace.siteUrl || "") || "haber sitesi";
  return `YAYIN KİMLİĞİ
Ad: ${workspace.brand}
Üslup: ${workspace.tone}
Kime: ${workspace.audience}
Ne yazar: ${workspace.contentFocus}
Asla: ${workspace.bannedTopics}
Hedef: ${host} haber kartı (başlık + spot + gövde)

HAM HABER
Başlık: ${input.title}
Kaynak: ${input.sourceName}
Tarih: ${input.sourceDate}
Link: ${input.sourceUrl}

${input.content.slice(0, 6000)}`;
}
