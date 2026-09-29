"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";

type Provider = {
  id: string;
  label: string;
  kind: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
  imageUsd: number;
  hasKey: boolean;
};

type Usage = {
  id: string;
  kind: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  createdAt: string;
};

/** Gemini hazır sesleri; not, Google’ın karakter tanımı. Türkçeyi hepsi okur. */
const GEMINI_VOICE_OPTIONS: { id: string; note: string }[] = [
  { id: "Kore", note: "kararlı (kadın)" },
  { id: "Aoede", note: "rahat (kadın)" },
  { id: "Leda", note: "genç (kadın)" },
  { id: "Zephyr", note: "parlak (kadın)" },
  { id: "Autonoe", note: "parlak (kadın)" },
  { id: "Callirrhoe", note: "sakin (kadın)" },
  { id: "Despina", note: "yumuşak (kadın)" },
  { id: "Erinome", note: "net (kadın)" },
  { id: "Laomedeia", note: "canlı (kadın)" },
  { id: "Achernar", note: "yumuşak (kadın)" },
  { id: "Gacrux", note: "olgun (kadın)" },
  { id: "Pulcherrima", note: "atılgan (kadın)" },
  { id: "Vindemiatrix", note: "nazik (kadın)" },
  { id: "Sulafat", note: "sıcak (kadın)" },
  { id: "Sadachbia", note: "canlı (kadın)" },
  { id: "Charon", note: "bilgilendirici (erkek)" },
  { id: "Puck", note: "enerjik (erkek)" },
  { id: "Fenrir", note: "heyecanlı (erkek)" },
  { id: "Orus", note: "kararlı (erkek)" },
  { id: "Enceladus", note: "nefesli (erkek)" },
  { id: "Iapetus", note: "net (erkek)" },
  { id: "Umbriel", note: "sakin (erkek)" },
  { id: "Algieba", note: "pürüzsüz (erkek)" },
  { id: "Algenib", note: "kalın (erkek)" },
  { id: "Rasalgethi", note: "bilgilendirici (erkek)" },
  { id: "Alnilam", note: "kararlı (erkek)" },
  { id: "Schedar", note: "dengeli (erkek)" },
  { id: "Achird", note: "samimi (erkek)" },
  { id: "Zubenelgenubi", note: "gündelik (erkek)" },
  { id: "Sadaltager", note: "bilgili (erkek)" },
];

function money(value: number) {
  return `$${value.toFixed(4)}`;
}

export default function AiPage() {
  const { id } = useParams<{ id: string }>();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [usages, setUsages] = useState<Usage[]>([]);
  const [totalUsd, setTotalUsd] = useState(0);
  const [monthUsd, setMonthUsd] = useState(0);
  const [label, setLabel] = useState("OpenAI");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [model, setModel] = useState("gpt-4o-mini");
  const [message, setMessage] = useState("");
  const [brand, setBrand] = useState("");
  const [name, setName] = useState("");
  const [tone, setTone] = useState("habercilik");
  const [audience, setAudience] = useState("");
  const [contentFocus, setContentFocus] = useState("");
  const [bannedTopics, setBannedTopics] = useState("");
  const [siteUrl, setSiteUrl] = useState("");
  const [siteToken, setSiteToken] = useState("");
  const [telegramBotToken, setTelegramBotToken] = useState("");
  const [telegramChatId, setTelegramChatId] = useState("");
  const [telegramUsername, setTelegramUsername] = useState("");
  const [hasTelegram, setHasTelegram] = useState(false);
  const [ingestIntervalMin, setIngestIntervalMin] = useState(60);
  const [topics, setTopics] = useState("");
  const [qualityThreshold, setQualityThreshold] = useState("dengeli");
  const [publishHours, setPublishHours] = useState("08:00-22:00");
  const [bulletinEnabled, setBulletinEnabled] = useState(false);
  const [bulletinTime, setBulletinTime] = useState("19:00");
  const [bulletinPrepareMinutes, setBulletinPrepareMinutes] = useState(75);
  const [bulletinFallbackMinutes, setBulletinFallbackMinutes] = useState(30);
  const [bulletinAutoPublish, setBulletinAutoPublish] = useState(false);
  const [bulletinNewsCount, setBulletinNewsCount] = useState(5);
  const [bulletinDurationSec, setBulletinDurationSec] = useState(45);
  const [bulletinAnchorMode, setBulletinAnchorMode] = useState("auto");
  const [hasKaggleJobToken, setHasKaggleJobToken] = useState(false);
  const [kaggleTokenPlain, setKaggleTokenPlain] = useState("");
  const [anchorEngine, setAnchorEngine] = useState("kaggle");
  const [didApiKey, setDidApiKey] = useState("");
  const [hasDidApiKey, setHasDidApiKey] = useState(false);
  const [telegramChannelId, setTelegramChannelId] = useState("");
  const [apifyToken, setApifyToken] = useState("");
  const [hasApifyToken, setHasApifyToken] = useState(false);
  const [ttsProvider, setTtsProvider] = useState("gemini");
  const [geminiVoiceFemale, setGeminiVoiceFemale] = useState("Kore");
  const [geminiVoiceMale, setGeminiVoiceMale] = useState("Charon");
  const [sampleBusy, setSampleBusy] = useState("");
  const [sampleUrl, setSampleUrl] = useState("");
  const [sampleLabel, setSampleLabel] = useState("");

  async function load() {
    const [aiResponse, identityResponse, settingsResponse] = await Promise.all([
      fetch(`/api/ai?workspaceId=${id}`, { cache: "no-store" }),
      fetch(`/api/workflows/${id}`, { cache: "no-store" }),
      fetch("/api/settings", { cache: "no-store" }),
    ]);
    const data = await aiResponse.json();
    const identity = await identityResponse.json();
    setProviders(data.providers || []);
    setUsages(data.usages || []);
    setTotalUsd(data.totalUsd || 0);
    setMonthUsd(data.monthUsd || 0);
    setBrand(identity.brand || "");
    setName(identity.name || "");
    setTone(identity.tone || "habercilik");
    setAudience(identity.audience || "");
    setContentFocus(identity.contentFocus || "");
    setBannedTopics(identity.bannedTopics || "");
    setSiteUrl(identity.siteUrl || "");
    setSiteToken(identity.siteToken || "");
    setTelegramBotToken(identity.telegramBotToken || "");
    setTelegramChatId(identity.telegramChatId || "");
    setTelegramUsername(identity.telegramUsername || "");
    setHasTelegram(Boolean(identity.hasTelegram));
    setTopics(identity.topics || "");
    setQualityThreshold(identity.qualityThreshold || "dengeli");
    setPublishHours(identity.publishHours || "08:00-22:00");
    setBulletinEnabled(Boolean(identity.bulletinEnabled));
    setBulletinTime(identity.bulletinTime || "19:00");
    setBulletinPrepareMinutes(identity.bulletinPrepareMinutes || 75);
    setBulletinFallbackMinutes(identity.bulletinFallbackMinutes || 30);
    setBulletinAutoPublish(Boolean(identity.bulletinAutoPublish));
    setBulletinNewsCount(identity.bulletinNewsCount || 5);
    setBulletinDurationSec(identity.bulletinDurationSec || 45);
    setBulletinAnchorMode(identity.bulletinAnchorMode || "auto");
    setHasKaggleJobToken(Boolean(identity.hasKaggleJobToken));
    setAnchorEngine(identity.anchorEngine === "did" ? "did" : "kaggle");
    setDidApiKey(identity.didApiKey || "");
    setHasDidApiKey(Boolean(identity.hasDidApiKey));
    setTelegramChannelId(identity.telegramChannelId || "");
    setApifyToken(identity.apifyToken || "");
    setHasApifyToken(Boolean(identity.hasApifyToken));
    setTtsProvider(identity.ttsProvider === "edge" ? "edge" : "gemini");
    setGeminiVoiceFemale(identity.geminiVoiceFemale || "Kore");
    setGeminiVoiceMale(identity.geminiVoiceMale || "Charon");
    const settings = await settingsResponse.json();
    setIngestIntervalMin(settings.ingestIntervalMin || 60);
  }

  useEffect(() => {
    load();
  }, [id]);

  async function saveIdentity() {
    const response = await fetch(`/api/workflows/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        brand,
        tone,
        audience,
        contentFocus,
        bannedTopics,
        siteUrl,
        siteToken,
        telegramBotToken,
        telegramChatId,
        topics,
        qualityThreshold,
        publishHours,
        bulletinEnabled,
        bulletinTime,
        bulletinPrepareMinutes,
        bulletinFallbackMinutes,
        bulletinAutoPublish,
        bulletinNewsCount,
        bulletinDurationSec,
        bulletinAnchorMode,
        anchorEngine,
        didApiKey,
        ttsProvider,
        geminiVoiceFemale,
        geminiVoiceMale,
        apifyToken,
        telegramChannelId,
      }),
    });
    const saved = await response.json();
    if (typeof saved.hasApifyToken === "boolean") {
      setHasApifyToken(saved.hasApifyToken);
      setApifyToken(saved.apifyToken || "");
    }
    if (typeof saved.hasDidApiKey === "boolean") {
      setHasDidApiKey(saved.hasDidApiKey);
      setDidApiKey(saved.didApiKey || "");
    }
    await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ingestIntervalMin }),
    });
    if (saved.telegramChatId) setTelegramChatId(saved.telegramChatId);
    if (saved.telegramUsername) setTelegramUsername(saved.telegramUsername);
    if (typeof saved.hasTelegram === "boolean") setHasTelegram(saved.hasTelegram);
    if (saved.telegramError) setMessage(`Kaydedildi ama Telegram: ${saved.telegramError}`);
    else if (saved.siteError) setMessage(`Kaydedildi ama site: ${saved.siteError}`);
    else if (saved.hasTelegram) setMessage("Kaydedildi. Telegram onay açık; Onayla deyince site ve sosyal gider.");
    else if (saved.telegramUsername) setMessage(`Kaydedildi. Telegram’da @${saved.telegramUsername} bota /start yaz.`);
    else if (telegramBotToken) setMessage("Kaydedildi. Şimdi bota Telegram’dan /start yaz.");
    else setMessage("Kaydedildi. Onaylanan haberler site ve bağlı sosyal hesaplara gider.");
  }

  async function playSample(role: "female" | "male") {
    setSampleBusy(role);
    setMessage("");
    try {
      const response = await fetch("/api/bulletins/voice-sample", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: id,
          role,
          provider: ttsProvider,
          voice: role === "female" ? geminiVoiceFemale : geminiVoiceMale,
        }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setMessage(data.error || "Örnek üretilemedi");
        return;
      }
      const blob = await response.blob();
      if (sampleUrl) URL.revokeObjectURL(sampleUrl);
      setSampleUrl(URL.createObjectURL(blob));
      setSampleLabel(`${role === "female" ? "Kadın" : "Erkek"}: ${decodeURIComponent(response.headers.get("X-Voice-Label") || "")}`);
    } finally {
      setSampleBusy("");
    }
  }

  async function kaggleToken(action: "yeni" | "sil") {
    const response = await fetch(`/api/workflows/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kaggleJobToken: action }),
    });
    const saved = await response.json();
    if (!response.ok) {
      setMessage(saved.error || "Anahtar işlemi başarısız");
      return;
    }
    setHasKaggleJobToken(Boolean(saved.hasKaggleJobToken));
    setKaggleTokenPlain(saved.kaggleJobTokenPlain || "");
    setMessage(action === "yeni" ? "Yeni Kaggle iş anahtarı üretildi; aşağıdan kopyala, bir daha gösterilmez." : "Kaggle iş anahtarı silindi.");
  }

  async function add(event: React.FormEvent) {
    event.preventDefault();
    await fetch("/api/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: id, label, apiKey, baseUrl, model }),
    });
    setApiKey("");
    setMessage("API bağlandı");
    load();
  }

  async function save(provider: Provider) {
    await fetch("/api/ai", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(provider),
    });
    setMessage("Güncellendi");
    load();
  }

  async function remove(providerId: string) {
    await fetch(`/api/ai/${providerId}`, { method: "DELETE" });
    load();
  }

  return (
    <div>
      <PageHeader
        title="Yapay zeka API"
        description="Kimliği bir kez doldur. Asıl yazım kuralları sistemde sabit; sen prompt yazmazsın."
      />

      <section className="card mb-8 grid gap-3 p-5">
        <div>
          <h3 className="font-medium">Yayın kimliği</h3>
          <p className="mt-1 text-sm text-muted">
            Yapay zeka her haberde bunları okur. Boş bırakırsan hazır varsayılanlar kullanılır.
          </p>
        </div>
        <label className="grid gap-1 text-sm">
          İş akışı adı
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          Bu hesap kim?
          <input className="field" value={brand} onChange={(e) => setBrand(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          Üslup
          <select className="field" value={tone} onChange={(e) => setTone(e.target.value)}>
            <option value="habercilik">Habercilik</option>
            <option value="samimi">Samimi</option>
            <option value="resmi">Resmi</option>
            <option value="uzman">Uzman</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Kime yazıyor?
          <textarea className="field min-h-20" value={audience} onChange={(e) => setAudience(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          Ne paylaşır?
          <textarea className="field min-h-20" value={contentFocus} onChange={(e) => setContentFocus(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          Asla yapma
          <textarea className="field min-h-20" value={bannedTopics} onChange={(e) => setBannedTopics(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          Öncelikli konular
          <textarea
            className="field min-h-20"
            value={topics}
            onChange={(e) => setTopics(e.target.value)}
            placeholder="Urfa, asayiş, eğitim, Şanlıurfaspor"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Kalite eşiği
          <select className="field" value={qualityThreshold} onChange={(e) => setQualityThreshold(e.target.value)}>
            <option value="genis">Geniş — daha çok taslak</option>
            <option value="dengeli">Dengeli</option>
            <option value="siki">Sıkı — az ve seçici</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Yayın saati
          <input
            className="field"
            value={publishHours}
            onChange={(e) => setPublishHours(e.target.value)}
            placeholder="08:00-22:00"
          />
        </label>
        <button className="btn-accent btn" type="button" onClick={saveIdentity}>
          Kimliği kaydet
        </button>
      </section>

      <section className="card mb-8 grid gap-3 p-5">
        <div>
          <h3 className="font-medium">Haber sitesi</h3>
          <p className="mt-1 text-sm text-muted">
            Onaylanan haber buraya basılır. Sitedeki .env içindeki OTOMASYON_ANAHTARI ile aynı anahtarı yaz. Domain değiştiyse yeni adresi kaydet.
          </p>
        </div>
        <label className="grid gap-1 text-sm">
          Site adresi
          <input
            className="field"
            value={siteUrl}
            onChange={(e) => setSiteUrl(e.target.value)}
            placeholder="https://ornek-haber-sitesi.com"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Site otomasyon anahtarı
          <input
            className="field"
            type="password"
            value={siteToken}
            onChange={(e) => setSiteToken(e.target.value)}
            placeholder="Sitedeki OTOMASYON_ANAHTARI"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Otomatik çekim aralığı (dakika)
          <input
            className="field"
            type="number"
            min={15}
            max={1440}
            value={ingestIntervalMin}
            onChange={(e) => setIngestIntervalMin(Number(e.target.value) || 60)}
          />
        </label>
        <p className="text-xs text-muted">Onaylayınca site hemen gider. Facebook/Instagram sıraya girer; her 30 dakikada biri paylaşılır.</p>
        <label className="grid gap-1 text-sm">
          Telegram bot token
          <input
            className="field"
            type="password"
            value={telegramBotToken}
            onChange={(e) => setTelegramBotToken(e.target.value)}
            placeholder="BotFather’dan @BotFather → /newbot"
          />
        </label>
        <label className="grid gap-1 text-sm">
          Telegram chat id (otomatik, /start yeter)
          <input
            className="field"
            value={telegramChatId}
            onChange={(e) => setTelegramChatId(e.target.value)}
            placeholder="Bota /start yazınca dolar"
          />
        </label>
        <p className="text-xs text-muted">
          {hasTelegram
            ? `Bağlı${telegramUsername ? `: @${telegramUsername}` : ""}. Yeni taslaklar Onayla / Reddet diye gelecek. /bekleyen yazınca kuyruk yeniden gelir.`
            : telegramUsername
              ? `Token doğru. Telegram’da @${telegramUsername} bota /start yaz, sohbet bağlansın.`
              : "1) Telegram’da @BotFather → /newbot  2) Token’ı kaydet  3) Bota /start yaz. Taslaklar Onayla / Reddet diye gelir."}
        </p>
        <p className="text-xs text-muted">
          Telegram’a link at: haber yapılır. Başına “övgü”, “eleştiri” veya “yorum” yazarsan o tonda yorumlu haber olur; hepsi onaya düşer.
        </p>
        <label className="grid gap-1 text-sm">
          Herkese açık Telegram kanalı (isteğe bağlı): yayınlanan her haber buraya da gider
          <input
            className="field"
            value={telegramChannelId}
            onChange={(e) => setTelegramChannelId(e.target.value)}
            placeholder="@ornekhaber veya t.me/ornekhaber"
            autoComplete="off"
          />
          <span className="text-xs text-muted">
            Telegram’da kanal aç, botu kanala yönetici olarak ekle (Mesaj gönderme izni), kanal adını buraya yaz.
          </span>
        </label>
        <label className="grid gap-1 text-sm">
          Apify API anahtarı (Instagram / Facebook hesap takibi; apify.com → Settings → API &amp; Integrations)
          <div className="flex gap-2">
            <input
              className="field flex-1"
              value={apifyToken}
              onChange={(e) => setApifyToken(e.target.value)}
              placeholder={hasApifyToken ? "tanımlı" : "apify_api_..."}
              autoComplete="off"
            />
            {hasApifyToken ? (
              <button className="btn-danger btn" type="button" onClick={() => setApifyToken("sil")}>
                Sil
              </button>
            ) : null}
          </div>
        </label>
        <button className="btn-accent btn" type="button" onClick={saveIdentity}>
          Site ve Telegram kaydet
        </button>
      </section>

      <section className="card mb-8 grid gap-3 p-5">
        <div>
          <h3 className="font-medium">Akşam bülteni</h3>
          <p className="mt-1 text-sm text-muted">
            Günde bir kez, günün haberlerinden TV haberi tarzında dikey video bülten üretir: bülteni bir gün kadın, ertesi gün
            erkek spiker okur; her haberde spiker ilk cümleyi kamerada okur, ardından haberin kendi videosu/fotoğrafı tam ekran
            gelir. Ekranda spiker adı ve yapay zeka ibaresi yoktur; yapay zeka notu yalnızca paylaşım metnindedir. Video
            Telegram’a onaya düşer; yayın saatinde Reels + hikaye + Facebook’a gider.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={bulletinEnabled} onChange={(e) => setBulletinEnabled(e.target.checked)} />
          Bülten açık (cron her 5 dakikada bakar)
        </label>
        <div className="grid gap-3 md:grid-cols-3">
          <label className="grid gap-1 text-sm">
            Yayın saati (İstanbul)
            <input className="field" value={bulletinTime} onChange={(e) => setBulletinTime(e.target.value)} placeholder="19:00" />
          </label>
          <label className="grid gap-1 text-sm">
            Hazırlığa kaç dk önce başlansın
            <input
              className="field"
              type="number"
              min={10}
              max={600}
              value={bulletinPrepareMinutes}
              onChange={(e) => setBulletinPrepareMinutes(Number(e.target.value) || 75)}
            />
          </label>
          <label className="grid gap-1 text-sm">
            Spiker videoları gelmezse beklemeyi bırak (yayına kaç dk kala)
            <input
              className="field"
              type="number"
              min={5}
              max={300}
              value={bulletinFallbackMinutes}
              onChange={(e) => setBulletinFallbackMinutes(Number(e.target.value) || 30)}
            />
          </label>
          <label className="grid gap-1 text-sm">
            Haber sayısı
            <input
              className="field"
              type="number"
              min={3}
              max={8}
              value={bulletinNewsCount}
              onChange={(e) => setBulletinNewsCount(Number(e.target.value) || 5)}
            />
          </label>
          <label className="grid gap-1 text-sm">
            Hedef süre (sn)
            <input
              className="field"
              type="number"
              min={30}
              max={90}
              value={bulletinDurationSec}
              onChange={(e) => setBulletinDurationSec(Number(e.target.value) || 45)}
            />
          </label>
          <label className="flex items-end gap-2 pb-2 text-sm">
            <input type="checkbox" checked={bulletinAutoPublish} onChange={(e) => setBulletinAutoPublish(e.target.checked)} />
            Onay bekleme, saatinde otomatik yayınla
          </label>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          <label className="grid gap-1 text-sm md:col-span-3">
            Spiker
            <select className="field" value={bulletinAnchorMode} onChange={(e) => setBulletinAnchorMode(e.target.value)}>
              <option value="auto">Günlük sırayla: bir gün kadın, ertesi gün erkek spiker (gelmezse haber görüntüsü)</option>
              <option value="none">Spikersiz — haber görüntüsü + dış ses</option>
            </select>
          </label>
        </div>
        <div className="rounded-xl border border-line p-3">
          <p className="text-sm font-medium">Spiker sesi</p>
          <p className="mt-1 text-xs text-muted">
            Gemini: doğal TV spikeri tonu; panelde kayıtlı Gemini API anahtarını kullanır, Gemini yanıt vermezse Edge’e düşer.
            Edge: Microsoft’un Emel ve Ahmet sesleri. Sesi değiştirdikten sonra kaydet.
          </p>
          <div className="mt-2 grid gap-3 md:grid-cols-3">
            <label className="grid gap-1 text-sm">
              Ses üreticisi
              <select className="field" value={ttsProvider} onChange={(e) => setTtsProvider(e.target.value)}>
                <option value="gemini">Gemini TTS (doğal, önerilen)</option>
                <option value="edge">Edge TTS (Emel / Ahmet)</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              Kadın spiker sesi
              <div className="flex gap-2">
                <select
                  className="field flex-1"
                  value={geminiVoiceFemale}
                  disabled={ttsProvider !== "gemini"}
                  onChange={(e) => setGeminiVoiceFemale(e.target.value)}
                >
                  {GEMINI_VOICE_OPTIONS.map((voice) => (
                    <option key={voice.id} value={voice.id}>
                      {voice.id} — {voice.note}
                    </option>
                  ))}
                </select>
                <button className="btn" type="button" disabled={Boolean(sampleBusy)} onClick={() => playSample("female")}>
                  {sampleBusy === "female" ? "…" : "Dinle"}
                </button>
              </div>
            </label>
            <label className="grid gap-1 text-sm">
              Erkek spiker sesi
              <div className="flex gap-2">
                <select
                  className="field flex-1"
                  value={geminiVoiceMale}
                  disabled={ttsProvider !== "gemini"}
                  onChange={(e) => setGeminiVoiceMale(e.target.value)}
                >
                  {GEMINI_VOICE_OPTIONS.map((voice) => (
                    <option key={voice.id} value={voice.id}>
                      {voice.id} — {voice.note}
                    </option>
                  ))}
                </select>
                <button className="btn" type="button" disabled={Boolean(sampleBusy)} onClick={() => playSample("male")}>
                  {sampleBusy === "male" ? "…" : "Dinle"}
                </button>
              </div>
            </label>
          </div>
          {sampleUrl ? (
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted">
              <audio controls autoPlay src={sampleUrl} className="h-8" />
              <span>{sampleLabel}</span>
            </div>
          ) : null}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="grid gap-1 text-sm">
            Spikerleri konuşturan motor
            <select className="field" value={anchorEngine} onChange={(e) => setAnchorEngine(e.target.value)}>
              <option value="kaggle">Kaggle GPU (SadTalker) — ücretsiz, zamanlanmış not defteri gerekir</option>
              <option value="did">D-ID — ücretli, daha doğal; API anahtarı gerekir</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            D-ID API anahtarı (Studio → Account Settings → API key, “KULLANICI:ŞİFRE”)
            <div className="flex gap-2">
              <input
                className="field flex-1"
                value={didApiKey}
                onChange={(e) => setDidApiKey(e.target.value)}
                placeholder={hasDidApiKey ? "tanımlı" : "yapıştır"}
                autoComplete="off"
              />
              {hasDidApiKey ? (
                <button className="btn-danger btn" type="button" onClick={() => setDidApiKey("sil")}>
                  Sil
                </button>
              ) : null}
            </div>
          </label>
        </div>
        <div className="rounded-xl border border-line p-3">
          <p className="text-sm font-medium">Kaggle iş anahtarı</p>
          <p className="mt-1 text-xs text-muted">
            Zamanlanmış Kaggle not defteri bu anahtarla iş kuyruğunu çeker ve spiker videosunu yükler. Kurulum: scripts/kaggle-anchor-notebook.md.
            Durum: {hasKaggleJobToken ? "anahtar tanımlı" : "anahtar yok"}.
          </p>
          {kaggleTokenPlain ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="field flex-1 select-all break-all text-xs">{kaggleTokenPlain}</code>
              <button
                className="btn"
                type="button"
                onClick={() => navigator.clipboard?.writeText(kaggleTokenPlain).catch(() => undefined)}
              >
                Kopyala
              </button>
            </div>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <button className="btn" type="button" onClick={() => kaggleToken("yeni")}>
              {hasKaggleJobToken ? "Anahtarı yenile" : "Anahtar üret"}
            </button>
            {hasKaggleJobToken ? (
              <button className="btn-danger btn" type="button" onClick={() => kaggleToken("sil")}>
                Anahtarı sil
              </button>
            ) : null}
          </div>
        </div>
        <p className="text-xs text-muted">
          Ses sırası: seçilen üretici → Edge (Emel / Ahmet) → Piper tek ses. Spiker videosu yayına {bulletinFallbackMinutes} dk kala gelmezse spiker yerine haber görüntüsü kullanılır.
          Spiker fotoğrafları Bülten sayfasındaki Spikerler kartından yüklenir. D-ID seçiliyse Kaggle anahtarı gerekmez.
        </p>
        <button className="btn-accent btn" type="button" onClick={saveIdentity}>
          Bülten ayarlarını kaydet
        </button>
      </section>

      <div className="mb-6 grid gap-3 md:grid-cols-2">
        <div className="card p-5">
          <p className="text-xs uppercase tracking-wide text-muted">Bu ay</p>
          <p className="mt-1 text-2xl font-semibold">{money(monthUsd)}</p>
        </div>
        <div className="card p-5">
          <p className="text-xs uppercase tracking-wide text-muted">Toplam</p>
          <p className="mt-1 text-2xl font-semibold">{money(totalUsd)}</p>
        </div>
      </div>
      {message ? <p className={`mb-4 text-sm ${/ama |hata|ulaşılamadı/i.test(message) ? "text-danger" : "text-ok"}`}>{message}</p> : null}

      <form className="card mb-8 grid gap-3 p-5" onSubmit={add}>
        <input className="field" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Ad" />
        <input className="field" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="API anahtarı" required />
        <input className="field" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        <input className="field" value={model} onChange={(e) => setModel(e.target.value)} />
        <button className="btn-accent btn" type="submit">
          API bağla
        </button>
      </form>

      <div className="space-y-4">
        {providers.map((provider) => (
          <article key={provider.id} className="card grid gap-3 p-5">
            <p className="text-sm text-muted">{provider.hasKey ? "Anahtar kayıtlı" : "Anahtar yok"}</p>
            <input
              className="field"
              value={provider.label}
              onChange={(e) =>
                setProviders((current) =>
                  current.map((item) => (item.id === provider.id ? { ...item, label: e.target.value } : item)),
                )
              }
            />
            <input
              className="field"
              type="password"
              value={provider.apiKey}
              onChange={(e) =>
                setProviders((current) =>
                  current.map((item) => (item.id === provider.id ? { ...item, apiKey: e.target.value } : item)),
                )
              }
            />
            <input
              className="field"
              value={provider.baseUrl}
              onChange={(e) =>
                setProviders((current) =>
                  current.map((item) => (item.id === provider.id ? { ...item, baseUrl: e.target.value } : item)),
                )
              }
            />
            <input
              className="field"
              value={provider.model}
              onChange={(e) =>
                setProviders((current) =>
                  current.map((item) => (item.id === provider.id ? { ...item, model: e.target.value } : item)),
                )
              }
            />
            <div className="grid gap-3 md:grid-cols-3">
              <label className="grid gap-1 text-sm">
                Girdi $ / 1M token
                <input
                  className="field"
                  type="number"
                  step="0.01"
                  value={provider.inputUsdPer1M}
                  onChange={(e) =>
                    setProviders((current) =>
                      current.map((item) =>
                        item.id === provider.id ? { ...item, inputUsdPer1M: Number(e.target.value) } : item,
                      ),
                    )
                  }
                />
              </label>
              <label className="grid gap-1 text-sm">
                Çıktı $ / 1M token
                <input
                  className="field"
                  type="number"
                  step="0.01"
                  value={provider.outputUsdPer1M}
                  onChange={(e) =>
                    setProviders((current) =>
                      current.map((item) =>
                        item.id === provider.id ? { ...item, outputUsdPer1M: Number(e.target.value) } : item,
                      ),
                    )
                  }
                />
              </label>
              <label className="grid gap-1 text-sm">
                Görsel $
                <input
                  className="field"
                  type="number"
                  step="0.01"
                  value={provider.imageUsd}
                  onChange={(e) =>
                    setProviders((current) =>
                      current.map((item) =>
                        item.id === provider.id ? { ...item, imageUsd: Number(e.target.value) } : item,
                      ),
                    )
                  }
                />
              </label>
            </div>
            <div className="flex gap-2">
              <button className="btn" type="button" onClick={() => save(provider)}>
                Kaydet
              </button>
              <button className="btn-danger btn" type="button" onClick={() => remove(provider.id)}>
                Sil
              </button>
            </div>
          </article>
        ))}
      </div>

      <h3 className="mt-10 mb-3 text-sm uppercase tracking-wide text-muted">Son kullanımlar</h3>
      <div className="space-y-2">
        {usages.map((usage) => (
          <div key={usage.id} className="card flex flex-wrap justify-between gap-2 px-4 py-3 text-sm">
            <span>
              {usage.kind} · {usage.model} · {usage.inputTokens + usage.outputTokens} token
            </span>
            <span className="text-accent">{money(usage.costUsd)}</span>
          </div>
        ))}
        {usages.length === 0 ? <p className="text-sm text-muted">Henüz harcama yok.</p> : null}
      </div>
    </div>
  );
}
