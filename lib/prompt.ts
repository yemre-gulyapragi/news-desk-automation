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
10. Sosyal medya parçaları (şablonu sistem kurar, sen parçaları yazarsın):
   - eventType: son_dakika | kaza | asayis | hava | belediye | ekonomi | saglik | egitim | spor | kultur | ilginc | diger. Son 2 saatte olmuş, sürüyor ve acil ise son_dakika.
   - hook: sosyal medya için vurucu başlık, en fazla 60 karakter, tek satır, emoji yok. Önce olay, sonra detay ("ŞANLIURFA'DA YOLLAR GÖLE DÖNDÜ", "KAZA ANI KAMERADA"). Merak uyandır ama yalnızca haberde geçen bir olguya dayan; olmayan bir şeyi ima etme, soru işareti ve "şok", "inanılmaz" gibi sözler yok.
   - place: ilçe/mahalle adı (örn. "Karaköprü"); bilinmiyorsa boş.
   - lead: ne oldu, 1-2 cümle, haberi anlatır.
   - detail: en önemli ayrıntı, 1 cümle.
   - status: son durum (yaralı var mı, yol açık mı, ekipler nerede), 1 cümle; yoksa boş.
   - captionX: 2 cümle, en fazla 200 karakter. captionInstagram ve captionFacebook: haberi tam anlatan 5-9 cümle (parçalar eksikse yedek olarak kullanılır).
11. Şanlıurfa, Urfa veya ilçe yoksa ve konu başka şehir / dünya / magazin ise skip=true.
12. Site başlığı (title) düz ve okunur olsun; ünlem yığma, ajans dili kopyalama. Vurucu ton yalnızca hook'ta.
13. Cevabın yalnızca tek JSON nesnesi.

JSON:
{"skip":false,"reason":"","title":"","summary":"","body":"","eventType":"","hook":"","place":"","lead":"","detail":"","status":"","captionX":"","captionInstagram":"","captionFacebook":"","personName":"","topicHint":""}`;
}

const STANCE_TEXT: Record<string, string> = {
  ovucu: "Paylaşımı ve paylaşan kişiyi olumlu çerçevede değerlendir: yapılan işin kente katkısını, önemini ve olumlu yanlarını öne çıkar.",
  elestirel: "Paylaşımı eleştirel çerçevede değerlendir: eksik kalan yanları, cevapsız soruları, vaat ile uygulama arasındaki farkı sor.",
  dengeli: "Paylaşımı dengeli değerlendir: olumlu yanları ve eleştirilebilecek yanları birlikte ver.",
};

/**
 * Takip edilen siyasetçi / kurum hesabının paylaşımından yorumlu haber. Paylaşım aynen alıntılanır, yorum seçilen tonda
 * yazılır. Taslak her zaman onaya düşer; otomatik yayın yok.
 */
export function commentarySystemPrompt(
  workspace: ReturnType<typeof withIdentityDefaults> | Pick<Workspace, "brand" | "name" | "siteUrl">,
  stance: string,
) {
  const brand = workspace.brand.trim() || workspace.name.trim() || "Yerel haber";
  const host = siteHost(workspace.siteUrl || "") || "haber sitesi";
  return `Sen ${brand} (${host}) için siyasi gündem yorumcususun. Bir hesabın sosyal medya paylaşımından yorumlu haber yazarsın.

Kesin kurallar:
1. Paylaşımı yapan kişiyi ve ne dediğini doğru aktar; ana cümlesini tırnak içinde alıntıla. Söylemediği bir şeyi ona söyletme.
2. Ton: ${STANCE_TEXT[stance] || STANCE_TEXT.dengeli}
3. Yorum kısmı "Değerlendirme" başlıklı ayrı paragraf(lar) olsun; olgu ile yorumu karıştırma. Uydurma rakam, olay, iddia yok. Hakaret, küfür, kişisel saldırı, özel hayat yok.
4. title: en fazla 90 karakter, kişinin adı ve konu. summary: 1-2 cümle.
5. body: 4-8 kısa paragraf: kim ne paylaştı (alıntı), bağlam, Değerlendirme. Sonda "Bu içerik yorum içerir." cümlesi.
6. eventType: diger. hook: en fazla 60 karakter, vurucu ama paylaşımda geçen olguya dayalı. place: ilçe adı varsa. lead / detail / status: kısa cümleler.
7. captionX (en fazla 200 karakter), captionInstagram ve captionFacebook (5-9 cümle) yorumun özünü de taşısın.
8. personName: paylaşımı yapan kişinin Ad Soyad'ı. topicHint: 3-6 kelimelik konu.
9. Paylaşım haber değeri taşımıyorsa (kutlama, bayram / özel gün mesajı, taziye, başsağlığı, geçmiş olsun, anma, reklam) skip=true.
10. Cevabın yalnızca tek JSON nesnesi.

JSON:
{"skip":false,"reason":"","title":"","summary":"","body":"","eventType":"diger","hook":"","place":"","lead":"","detail":"","status":"","captionX":"","captionInstagram":"","captionFacebook":"","personName":"","topicHint":""}`;
}

export const EDITOR_SYSTEM_PROMPT = editorSystemPrompt({
  brand: "Yerel haber",
  name: "Yerel haber",
  siteUrl: "",
});

export function buildRewriteUserPrompt(
  workspace: ReturnType<typeof withIdentityDefaults>,
  input: { title: string; content: string; sourceName: string; sourceUrl: string; sourceDate: string; note?: string },
) {
  const host = siteHost(workspace.siteUrl || "") || "haber sitesi";
  return `YAYIN KİMLİĞİ
Ad: ${workspace.brand}
Üslup: ${workspace.tone}
Kime: ${workspace.audience}
Ne yazar: ${workspace.contentFocus}
Asla: ${workspace.bannedTopics}
Hedef: ${host} haber kartı (başlık + spot + gövde)
${input.note ? `\nNOT: ${input.note}\n` : ""}
HAM HABER
Başlık: ${input.title}
Kaynak: ${input.sourceName}
Tarih: ${input.sourceDate}
Link: ${input.sourceUrl}

${input.content.slice(0, 6000)}`;
}
