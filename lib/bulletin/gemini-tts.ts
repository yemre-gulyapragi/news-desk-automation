import { writeFile } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/db";
import type { AnchorRole } from "@/lib/bulletin/script";
import { probe, requireFfmpeg, run } from "@/lib/video";

/**
 * Gemini TTS: panelde tanımlı Gemini API anahtarıyla (AiProvider, generativelanguage.googleapis.com)
 * doğal Türkçe spiker sesi. Yanıt ham PCM'dir (16 bit, 24 kHz, tek kanal); ffmpeg ile wav'a çevrilir.
 */

export const GEMINI_VOICES = [
  "Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede", "Callirrhoe", "Autonoe",
  "Enceladus", "Iapetus", "Umbriel", "Algieba", "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia",
  "Achernar", "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi", "Vindemiatrix",
  "Sadachbia", "Sadaltager", "Sulafat",
] as const;

export const GEMINI_DEFAULT_VOICES: Record<AnchorRole, string> = { female: "Kore", male: "Charon" };

/** Sırayla denenir: bulunamayan (404) veya kotası dolan (429, iki bekleme sonrası) model atlanır. */
const MODEL_CANDIDATES = [
  process.env.GEMINI_TTS_MODEL || "",
  "gemini-3.8-flash-tts",
  "gemini-3.8-flash-lite-tts",
  "gemini-3.1-flash-tts-preview",
  "gemini-2.5-flash-preview-tts",
].filter(Boolean);

const API = "https://generativelanguage.googleapis.com/v1beta";

export type GeminiTtsConfig = { apiKey: string; voices: Record<AnchorRole, string> };

export function isGeminiVoice(value: string): boolean {
  return (GEMINI_VOICES as readonly string[]).includes(value);
}

/** İş akışının Gemini anahtarı: baseUrl generativelanguage.googleapis.com olan ilk sağlayıcı. */
export async function geminiApiKey(workspaceId: string): Promise<string> {
  const providers = await prisma.aiProvider.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } });
  const gemini = providers.find((p) => /generativelanguage\.googleapis\.com/i.test(p.baseUrl) && p.apiKey.trim());
  return gemini?.apiKey.trim() || (process.env.GEMINI_API_KEY || "").trim();
}

/** İş akışı ayarlarından Gemini ses yapılandırması; anahtar yoksa null. */
export async function geminiConfigOf(
  workspace: { id: string; geminiVoiceFemale?: string; geminiVoiceMale?: string },
): Promise<GeminiTtsConfig | null> {
  const apiKey = await geminiApiKey(workspace.id);
  if (!apiKey) return null;
  return {
    apiKey,
    voices: {
      female: isGeminiVoice(workspace.geminiVoiceFemale || "") ? workspace.geminiVoiceFemale! : GEMINI_DEFAULT_VOICES.female,
      male: isGeminiVoice(workspace.geminiVoiceMale || "") ? workspace.geminiVoiceMale! : GEMINI_DEFAULT_VOICES.male,
    },
  };
}

function directorNotes(role: AnchorRole) {
  const who = role === "female" ? "a Turkish female TV news anchor in her thirties" : "a Turkish male TV news anchor in his late thirties";
  return `# AUDIO PROFILE: ${role === "female" ? "Elif" : "Emre"}
## Prime-time news anchor

## THE SCENE
A quiet, modern television news studio in Şanlıurfa, Türkiye. The evening bulletin is live. The anchor sits at the desk, calm and composed, looking straight into the camera.

### DIRECTOR'S NOTES
Style: ${who}. Professional mainstream Turkish news delivery: calm, clear, confident, warm but neutral. No drama, no sales tone, no smile in the voice beyond a light warmth. Every word articulated cleanly; proper Turkish pronunciation of place names and proper nouns.
Pace: Steady, measured news pace with natural short pauses at commas and full stops. Do not rush; do not drag.
Accent: Standard Istanbul Turkish.
Read the transcript exactly as written. Do not add, translate, or comment.

#### TRANSCRIPT
`;
}

let resolvedModel = "";

class GeminiHttpError extends Error {
  constructor(public status: number, message: string, public retryAfterSec = 0) {
    super(message);
  }
}

function retryDelaySeconds(body: string, fallback: number) {
  const match = body.match(/retry(?:Delay|-after)[^0-9]*([0-9.]+)s?/i);
  const value = match ? Number(match[1]) : NaN;
  return Number.isFinite(value) && value > 0 ? Math.min(90, value) : fallback;
}

async function requestPcm(apiKey: string, model: string, voice: string, prompt: string) {
  const response = await fetch(`${API}/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await response.text();
  if (!response.ok) {
    const brief = text.replace(/\s+/g, " ").slice(0, 300);
    throw new GeminiHttpError(response.status, `Gemini TTS ${response.status}: ${brief}`, retryDelaySeconds(text, 20));
  }
  const data = JSON.parse(text) as {
    candidates?: { content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] } }[];
    promptFeedback?: { blockReason?: string };
  };
  const part = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part?.inlineData?.data) {
    throw new GeminiHttpError(200, `Gemini TTS ses döndürmedi${data.promptFeedback?.blockReason ? ` (${data.promptFeedback.blockReason})` : ""}`);
  }
  const rate = Number((part.inlineData.mimeType || "").match(/rate=(\d+)/)?.[1] || 24000);
  return { pcm: Buffer.from(part.inlineData.data, "base64"), rate };
}

/** Baştaki ve sondaki sessizlik; parçalar arası boşluğu birleştirme adımı kendisi ekler. */
const TRIM_FILTER = [
  "silenceremove=start_periods=1:start_duration=0:start_threshold=-45dB",
  "areverse",
  "silenceremove=start_periods=1:start_duration=0:start_threshold=-45dB",
  "areverse",
].join(",");

/**
 * Gemini bazen cümleyi okuduktan sonra tekrarlar ya da fazladan konuşur (6 kelimeye 56 sn). Normal okuma saniyede
 * 11-15 karakterdir; bu sınırı aşan parça bozuk sayılır.
 */
export function maxSpeechSeconds(text: string) {
  return text.trim().length / 8 + 1.2;
}

const GEMINI_TAKES = 3;

type GeminiTake = { file: string; model: string; voice: string; duration: number };

async function requestWav(config: GeminiTtsConfig, role: AnchorRole, text: string, dir: string, name: string): Promise<GeminiTake> {
  const voice = config.voices[role] || GEMINI_DEFAULT_VOICES[role];
  const prompt = directorNotes(role) + text.trim();
  const models = resolvedModel ? [resolvedModel, ...MODEL_CANDIDATES.filter((m) => m !== resolvedModel)] : MODEL_CANDIDATES;
  let lastError: Error | null = null;
  for (const model of models) {
    let quotaWaits = 0;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const { pcm, rate } = await requestPcm(config.apiKey, model, voice, prompt);
        if (pcm.length < 4000) throw new GeminiHttpError(200, "Gemini TTS çok kısa ses döndürdü");
        resolvedModel = model;
        const raw = path.join(dir, `${name}.pcm`);
        const wav = path.join(dir, `${name}.wav`);
        await writeFile(raw, pcm);
        const { ffmpeg } = await requireFfmpeg();
        await run(ffmpeg, ["-y", "-f", "s16le", "-ar", String(rate), "-ac", "1", "-i", raw, "-af", TRIM_FILTER, "-c:a", "pcm_s16le", wav], 60000);
        const { duration } = await probe(wav);
        if (!Number.isFinite(duration) || duration < 0.3) throw new GeminiHttpError(200, "Gemini TTS sessiz ses döndürdü");
        return { file: wav, model, voice, duration };
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        lastError = err;
        const status = err instanceof GeminiHttpError ? err.status : 0;
        if (status === 404 || status === 400) break; // model yok / desteklenmiyor → sıradaki model
        if (status === 429) {
          quotaWaits += 1;
          if (quotaWaits > 2) break; // bu modelin kotası dolu → sıradaki model
          await new Promise((resolve) => setTimeout(resolve, (err as GeminiHttpError).retryAfterSec * 1000));
          continue;
        }
        if (status === 401 || status === 403) throw err; // anahtar sorunu: beklemenin anlamı yok
        await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
      }
    }
  }
  throw lastError || new Error("Gemini TTS başarısız");
}

/** Bozuk parçada cümle genellikle ilk uzun duraksamada biter; oradan keser. Uygun duraksama yoksa null. */
async function cutAtFirstPause(take: GeminiTake, text: string, dir: string, name: string): Promise<GeminiTake | null> {
  const { ffmpeg } = await requireFfmpeg();
  const log = await run(ffmpeg, ["-hide_banner", "-i", take.file, "-af", "silencedetect=noise=-40dB:d=0.45", "-f", "null", "-"], 60000);
  const earliest = text.trim().length / 18;
  const pause = [...log.matchAll(/silence_start:\s*([0-9.]+)/g)].map((m) => Number(m[1])).find((at) => at >= earliest);
  if (pause === undefined) return null;
  const file = path.join(dir, `${name}-kesik.wav`);
  await run(ffmpeg, ["-y", "-i", take.file, "-t", (pause + 0.1).toFixed(3), "-c:a", "pcm_s16le", file], 60000);
  const { duration } = await probe(file);
  return Number.isFinite(duration) && duration >= 0.3 ? { ...take, file, duration } : null;
}

/**
 * Bir metni verilen sesle seslendirir; 24 kHz wav dosya yolu döner.
 * 429'da bekler ve tekrar dener; model yoksa veya kota bitmişse sıradaki modele geçer.
 * Parça metne göre anormal uzunsa yeniden üretilir; hepsi bozuksa en kısası ilk duraksamadan kesilir.
 */
export async function synthesizeGemini(config: GeminiTtsConfig, role: AnchorRole, text: string, dir: string, name: string) {
  const limit = maxSpeechSeconds(text);
  let best: GeminiTake | null = null;
  for (let take = 0; take < GEMINI_TAKES; take += 1) {
    const current = await requestWav(config, role, text, dir, take ? `${name}-${take}` : name);
    if (!best || current.duration < best.duration) best = current;
    if (current.duration <= limit) return { ...best, warning: "" };
  }
  const found = best!;
  const cut = await cutAtFirstPause(found, text, dir, name).catch(() => null);
  const snippet = text.trim().slice(0, 50);
  if (cut && cut.duration <= limit) {
    return { ...cut, warning: `Gemini "${snippet}" parçasını ${GEMINI_TAKES} kez uzun okudu (${found.duration.toFixed(1)} sn); ilk duraksamadan kesildi.` };
  }
  return { ...found, warning: `Gemini "${snippet}" parçası ${found.duration.toFixed(1)} sn (beklenen en fazla ${limit.toFixed(1)} sn); dinleyip kontrol et.` };
}

export function geminiModelInUse() {
  return resolvedModel;
}
