import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import {
  ANCHOR_ROLES,
  CAM_VO_GAP_SEC,
  SEGMENT_GAP_SEC,
  type AnchorRole,
  type ScriptSegment,
  type SegmentKind,
} from "@/lib/bulletin/script";
import { probe, requireFfmpeg, resolveBinary, run } from "@/lib/video";
import { geminiModelInUse, synthesizeGemini, type GeminiTtsConfig } from "@/lib/bulletin/gemini-tts";

export type TtsProvider = "gemini" | "edge" | "piper";

export type WordTiming = {
  word: string;
  start: number;
  end: number;
  /** scriptSegments() içindeki segment sırası */
  segment: number;
};

export type SegmentTiming = {
  segment: number;
  kind: SegmentKind;
  role: AnchorRole;
  index: number;
  draftId: string;
  text: string;
  start: number;
  end: number;
};

/** Spikerin kamerada okuduğu parçaların arka arkaya birleşmiş sesi (dudak senkronu girdisi). */
export type AnchorClip = { segment: number; start: number; end: number };
export type AnchorAudioTrack = { path: string; duration: number; clips: AnchorClip[] };
export type AnchorAudio = Partial<Record<AnchorRole, AnchorAudioTrack>>;

export type TtsResult = {
  provider: TtsProvider;
  voice: string;
  audioPath: string;
  duration: number;
  words: WordTiming[];
  segments: SegmentTiming[];
  anchorAudio: AnchorAudio;
  warnings: string[];
};

export const EDGE_VOICES: Record<AnchorRole, string> = {
  female: "tr-TR-EmelNeural",
  male: "tr-TR-AhmetNeural",
};
export const EDGE_RATE = "+10%";
export const PIPER_DEFAULT_VOICE = "tr_TR-fahrettin-medium";
/** Spiker sesinde kamera parçaları arasındaki sessizlik. */
const ANCHOR_CLIP_GAP_SEC = 0.25;
const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");

export function isOnCamera(kind: SegmentKind) {
  return kind !== "vo";
}

export function parseAnchorAudio(raw: string): AnchorAudio {
  try {
    const data = JSON.parse(raw || "{}") as AnchorAudio;
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

const EDGE_PY = `
import asyncio, json, sys
import edge_tts
text_file, out_mp3, out_json, voice, rate = sys.argv[1:6]
text = open(text_file, encoding="utf-8").read()
async def once():
    com = edge_tts.Communicate(text, voice, rate=rate, boundary="WordBoundary")
    words, audio = [], bytearray()
    async for chunk in com.stream():
        if chunk["type"] == "audio":
            audio.extend(chunk["data"])
        elif chunk["type"] == "WordBoundary":
            words.append({"word": chunk["text"], "start": chunk["offset"] / 10_000_000, "end": (chunk["offset"] + chunk["duration"]) / 10_000_000})
    if not audio:
        raise RuntimeError("bos ses")
    return words, bytes(audio)
async def main():
    # Sunucu aginda bağlanma hatalari oluyor; her deneme yeni baglanti acar.
    last = None
    for attempt in range(4):
        try:
            words, audio = await once()
            break
        except Exception as exc:
            last = exc
            await asyncio.sleep(2 * (attempt + 1))
    else:
        raise last
    with open(out_mp3, "wb") as f:
        f.write(audio)
    json.dump(words, open(out_json, "w", encoding="utf-8"), ensure_ascii=False)
asyncio.run(main())
`;

let pythonCmd: string | null = null;
let edgeCliCmd: string | null = null;
let piperCmd: string | null = null;

async function findPython() {
  if (pythonCmd !== null) return pythonCmd;
  const candidates = [process.env.PYTHON_BIN || "", "python3", "python", "python.exe", "python3.exe"].filter(Boolean);
  for (const name of candidates) {
    const resolved = await resolveBinary([name]);
    try {
      await run(resolved, ["-c", "import edge_tts"], 20000);
      pythonCmd = resolved;
      return pythonCmd;
    } catch {
      // sonraki aday
    }
  }
  pythonCmd = "";
  return pythonCmd;
}

async function findEdgeCli() {
  if (edgeCliCmd !== null) return edgeCliCmd;
  const resolved = await resolveBinary([process.env.EDGE_TTS_BIN || "edge-tts.exe", "edge-tts"].filter(Boolean));
  try {
    await run(resolved, ["--version"], 20000);
    edgeCliCmd = resolved;
  } catch {
    edgeCliCmd = "";
  }
  return edgeCliCmd;
}

async function findPiper() {
  if (piperCmd !== null) return piperCmd;
  const resolved = await resolveBinary([process.env.PIPER_BIN || "piper.exe", "piper"].filter(Boolean));
  try {
    await run(resolved, ["--help"], 20000);
    piperCmd = resolved;
  } catch {
    piperCmd = "";
  }
  return piperCmd;
}

type RawWord = { word: string; start: number; end: number };

function normalizeToken(value: string) {
  return value
    .toLocaleLowerCase("tr-TR")
    .replace(/[^a-zçğıöşü0-9]/gi, "");
}

/** Metnin kelimelerini TTS kelime sınırlarıyla hizalar; eşleşmeyen kısım oransal dağıtılır. */
function alignWords(text: string, raw: RawWord[], start: number, end: number): { word: string; start: number; end: number }[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const normalized = tokens.map(normalizeToken);
  const result: { word: string; start: number; end: number }[] = [];
  let cursor = 0;
  const spread = (list: string[], fromTime: number, toTime: number) => {
    const span = (toTime - fromTime) / (list.length || 1);
    list.forEach((word, index) => {
      result.push({ word, start: fromTime + span * index, end: fromTime + span * (index + 1) });
    });
  };
  for (const boundary of raw) {
    const parts = boundary.word.split(/\s+/).map(normalizeToken).filter(Boolean);
    if (!parts.length || cursor >= tokens.length) continue;
    // en fazla 3 token ileriden eşleşme ara
    let found = -1;
    for (let j = cursor; j <= Math.min(tokens.length - parts.length, cursor + 3); j += 1) {
      if (parts.every((part, k) => normalized[j + k] === part)) {
        found = j;
        break;
      }
    }
    if (found < 0) continue;
    const prevEnd = result.length ? result[result.length - 1].end : start;
    if (found > cursor) spread(tokens.slice(cursor, found), prevEnd, boundary.start);
    spread(tokens.slice(found, found + parts.length), boundary.start, boundary.end);
    cursor = found + parts.length;
  }
  if (result.length < tokens.length) {
    const prevEnd = result.length ? result[result.length - 1].end : start;
    const rest = tokens.slice(result.length);
    const totalChars = rest.reduce((sum, word) => sum + word.length, 0) || 1;
    let at = prevEnd;
    for (const word of rest) {
      const span = Math.max(0.08, ((end - prevEnd) * word.length) / totalChars);
      result.push({ word, start: at, end: Math.min(end, at + span) });
      at += span;
    }
  }
  return result.map((item) => ({
    word: item.word,
    start: Math.max(start, Math.min(end, item.start)),
    end: Math.max(start, Math.min(end, item.end)),
  }));
}

async function synthesizeEdgePython(python: string, voice: string, text: string, dir: string, name: string) {
  const textFile = path.join(dir, `${name}.txt`);
  const mp3 = path.join(dir, `${name}.mp3`);
  const json = path.join(dir, `${name}.json`);
  await writeFile(textFile, text, "utf8");
  await run(python, ["-", textFile, mp3, json, voice, EDGE_RATE], 90000, { input: EDGE_PY });
  const words = JSON.parse(await readFile(json, "utf8")) as RawWord[];
  const buffer = await readFile(mp3);
  if (buffer.length < 1000) throw new Error("Edge TTS boş ses döndürdü");
  return { file: mp3, words };
}

async function synthesizeEdgeCli(cli: string, voice: string, text: string, dir: string, name: string) {
  const textFile = path.join(dir, `${name}.txt`);
  const mp3 = path.join(dir, `${name}.mp3`);
  await writeFile(textFile, text, "utf8");
  // Sunucu ağında bağlanma hataları oluyor; her deneme yeni bağlantı açar.
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await run(cli, ["--voice", voice, `--rate=${EDGE_RATE}`, "--file", textFile, "--write-media", mp3], 90000);
      const buffer = await readFile(mp3).catch(() => Buffer.alloc(0));
      if (buffer.length < 1000) throw new Error("Edge TTS boş ses döndürdü");
      return { file: mp3, words: [] as RawWord[] };
    } catch (error) {
      lastError = error;
      await rm(mp3, { force: true }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Edge TTS başarısız");
}

async function synthesizePiper(piper: string, text: string, dir: string, name: string) {
  const model = (process.env.PIPER_MODEL || "").trim();
  if (!model) {
    throw new Error("Piper için PIPER_MODEL (.onnx dosya yolu) tanımlı değil");
  }
  const wav = path.join(dir, `${name}.wav`);
  await run(piper, ["--model", model, "--output_file", wav, "--length_scale", "0.9"], 120000, { input: text });
  const buffer = await readFile(wav);
  if (buffer.length < 1000) throw new Error("Piper boş ses döndürdü");
  return { file: wav, words: [] as RawWord[] };
}

/** Parçaları sırayla birleştirir; her parçanın ardına gaps[i] saniye sessizlik eklenir. */
async function concatAudio(files: string[], gaps: number[], output: string) {
  const { ffmpeg } = await requireFfmpeg();
  const inputs = files.flatMap((file) => ["-i", file]);
  const chains = files.map(
    (_, i) => `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,apad=pad_dur=${Math.max(0.02, gaps[i] ?? 0).toFixed(3)}[a${i}]`,
  );
  const filter = `${chains.join(";")};${files.map((_, i) => `[a${i}]`).join("")}concat=n=${files.length}:v=0:a=1[out]`;
  await run(
    ffmpeg,
    ["-y", ...inputs, "-filter_complex", filter, "-map", "[out]", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", output],
    120000,
  );
}

const SAMPLE_TEXT: Record<AnchorRole, string> = {
  female:
    "İyi akşamlar, günün öne çıkan haberleriyle karşınızdayız. Şanlıurfa'da bugün hava sıcaklığı mevsim normallerinin üzerinde seyretti.",
  male:
    "İyi akşamlar, günün öne çıkan haberleriyle karşınızdayız. Karaköprü'de yeni kavşak düzenlemesi bu sabah trafiğe açıldı.",
};

/** Panelde "Örnek dinle": iki cümlelik deneme sesi (wav/mp3 dosyası ve mime türü). */
export async function synthesizeSample(input: {
  provider: TtsProvider;
  role: AnchorRole;
  gemini?: GeminiTtsConfig | null;
  text?: string;
}): Promise<{ buffer: Buffer; mime: string; label: string }> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "bulten-sample-"));
  const text = (input.text || SAMPLE_TEXT[input.role]).trim().slice(0, 400);
  try {
    if (input.provider === "gemini") {
      if (!input.gemini?.apiKey) throw new Error("Gemini API anahtarı yok (Yapay zeka API → sağlayıcı).");
      const out = await synthesizeGemini(input.gemini, input.role, text, tmp, "ornek");
      return { buffer: await readFile(out.file), mime: "audio/wav", label: `${out.voice} · ${out.model}` };
    }
    if (input.provider === "edge") {
      const python = await findPython();
      const cli = await findEdgeCli();
      const voice = EDGE_VOICES[input.role];
      const out = python
        ? await synthesizeEdgePython(python, voice, text, tmp, "ornek")
        : cli
          ? await synthesizeEdgeCli(cli, voice, text, tmp, "ornek")
          : null;
      if (!out) throw new Error("edge-tts kurulu değil.");
      return { buffer: await readFile(out.file), mime: "audio/mpeg", label: voice };
    }
    const piper = await findPiper();
    if (!piper) throw new Error("Piper kurulu değil.");
    const out = await synthesizePiper(piper, text, tmp, "ornek");
    return { buffer: await readFile(out.file), mime: "audio/wav", label: PIPER_DEFAULT_VOICE };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function ttsAvailability() {
  const [python, cli, piper] = await Promise.all([findPython(), findEdgeCli(), findPiper()]);
  return {
    edge: Boolean(python || cli),
    edgeWordTimings: Boolean(python),
    piper: Boolean(piper) && Boolean((process.env.PIPER_MODEL || "").trim()),
  };
}

function gapAfter(segments: ScriptSegment[], index: number) {
  const current = segments[index];
  const next = segments[index + 1];
  if (!next) return SEGMENT_GAP_SEC;
  return current.kind === "cam" && next.kind === "vo" && current.index === next.index ? CAM_VO_GAP_SEC : SEGMENT_GAP_SEC;
}

type Piece = { file: string; words: RawWord[]; duration: number };

/** Her spiker için yalnızca kamerada okuduğu parçaları birleştirir (dudak senkronu bu sese göre üretilir). */
async function buildAnchorAudio(bulletinId: string, segments: ScriptSegment[], pieces: Piece[]): Promise<AnchorAudio> {
  const result: AnchorAudio = {};
  const stamp = Date.now();
  for (const role of ANCHOR_ROLES) {
    const indexes = segments.map((segment, i) => (segment.role === role && isOnCamera(segment.kind) ? i : -1)).filter((i) => i >= 0);
    if (!indexes.length) continue;
    const filename = `bulten-${bulletinId}-kamera-${role}-${stamp}.m4a`;
    const output = path.join(UPLOAD_DIR, filename);
    const gaps = indexes.map(() => ANCHOR_CLIP_GAP_SEC);
    await concatAudio(
      indexes.map((i) => pieces[i].file),
      gaps,
      output,
    );
    const clips: AnchorClip[] = [];
    let offset = 0;
    for (const i of indexes) {
      clips.push({ segment: i, start: offset, end: offset + pieces[i].duration });
      offset += pieces[i].duration + ANCHOR_CLIP_GAP_SEC;
    }
    const info = await probe(output);
    result[role] = {
      path: `/uploads/${filename}`,
      duration: Number.isFinite(info.duration) && info.duration > 0 ? info.duration : offset,
      clips,
    };
  }
  return result;
}

/**
 * Segmentleri kendi spikerinin sesiyle tek tek seslendirir, aralarına kısa boşluk koyup birleştirir.
 * Sıra: Gemini (ayarlıysa ve anahtar varsa) → Edge (python modülü, kelime zamanlı) → Edge CLI → Piper (tek ses).
 * Bir sağlayıcı herhangi bir parçada başarısız olursa bülten baştan sıradaki sağlayıcıyla okunur (tek ses tutarlılığı).
 */
export async function synthesizeBulletin(input: {
  bulletinId: string;
  segments: ScriptSegment[];
  prefer?: TtsProvider;
  gemini?: GeminiTtsConfig | null;
}): Promise<TtsResult> {
  await mkdir(UPLOAD_DIR, { recursive: true });
  const tmp = await mkdtemp(path.join(os.tmpdir(), "bulten-tts-"));
  const warnings: string[] = [];
  try {
    const python = await findPython();
    const cli = await findEdgeCli();
    const piper = await findPiper();

    type Engine = {
      provider: TtsProvider;
      voice: string;
      fn: (text: string, role: AnchorRole, name: string) => Promise<{ file: string; words: RawWord[] }>;
    };
    const activeRoles = ANCHOR_ROLES.filter((role) => input.segments.some((segment) => segment.role === role));
    const edgeLabel = activeRoles.map((role) => EDGE_VOICES[role]).join(" + ");
    const engines: Engine[] = [];
    if (input.prefer === "gemini" && input.gemini?.apiKey) {
      const gemini = input.gemini;
      engines.push({
        provider: "gemini",
        voice: activeRoles.map((role) => gemini.voices[role]).join(" + "),
        fn: async (text, role, name) => {
          const out = await synthesizeGemini(gemini, role, text, tmp, name);
          if (out.warning) warnings.push(out.warning);
          return { file: out.file, words: [] as RawWord[] };
        },
      });
    } else if (input.prefer === "gemini") {
      warnings.push("Gemini ses seçili ama Gemini API anahtarı yok (Yapay zeka API → sağlayıcı); Edge kullanıldı.");
    }
    if (python) {
      engines.push({
        provider: "edge",
        voice: edgeLabel,
        fn: (text, role, name) => synthesizeEdgePython(python, EDGE_VOICES[role], text, tmp, name),
      });
    }
    if (cli) {
      engines.push({
        provider: "edge",
        voice: edgeLabel,
        fn: (text, role, name) => synthesizeEdgeCli(cli, EDGE_VOICES[role], text, tmp, name),
      });
    }
    if (piper) engines.push({ provider: "piper", voice: PIPER_DEFAULT_VOICE, fn: (text, _role, name) => synthesizePiper(piper, text, tmp, name) });
    if (input.prefer === "piper") engines.sort((a, b) => (a.provider === "piper" ? -1 : b.provider === "piper" ? 1 : 0));

    if (!engines.length) {
      throw new Error(
        "Ses üretilemedi: edge-tts veya piper kurulu değil. Sunucuda `pip install edge-tts` çalıştır (Piper için PIPER_BIN + PIPER_MODEL).",
      );
    }

    let lastError = "";
    for (const engine of engines) {
      try {
        const pieces: Piece[] = [];
        for (let i = 0; i < input.segments.length; i += 1) {
          const segment = input.segments[i];
          const piece = await engine.fn(segment.text, segment.role, `seg-${i}`);
          const info = await probe(piece.file);
          if (!Number.isFinite(info.duration) || info.duration <= 0) throw new Error("Segment sesi okunamadı");
          pieces.push({ ...piece, duration: info.duration });
        }
        const gaps = input.segments.map((_, i) => gapAfter(input.segments, i));
        const filename = `bulten-${input.bulletinId}-${Date.now()}.m4a`;
        const output = path.join(UPLOAD_DIR, filename);
        await concatAudio(
          pieces.map((piece) => piece.file),
          gaps,
          output,
        );
        const final = await probe(output);

        const words: WordTiming[] = [];
        const segments: SegmentTiming[] = [];
        let offset = 0;
        pieces.forEach((piece, index) => {
          const segment = input.segments[index];
          const start = offset;
          const end = offset + piece.duration;
          const aligned = alignWords(segment.text, piece.words, 0, piece.duration);
          for (const word of aligned) {
            words.push({ word: word.word, start: start + word.start, end: start + word.end, segment: index });
          }
          segments.push({
            segment: index,
            kind: segment.kind,
            role: segment.role,
            index: segment.index,
            draftId: segment.draftId,
            text: segment.text,
            start,
            end,
          });
          offset = end + Math.max(0.02, gaps[index]);
        });
        const anchorAudio = await buildAnchorAudio(input.bulletinId, input.segments, pieces);
        if (engine.provider === "edge" && !pieces.some((piece) => piece.words.length)) {
          warnings.push("Edge TTS kelime zamanları alınamadı (python edge_tts modülü yok); altyazı zamanları tahmini.");
        }
        if (engine.provider === "piper") {
          warnings.push("Edge çalışmadı, yedek Piper sesi kullanıldı: iki spiker aynı sesle okur, altyazı zamanları tahmini.");
        }
        return {
          provider: engine.provider,
          voice: engine.provider === "gemini" ? `${engine.voice} · ${geminiModelInUse() || "gemini"}` : engine.voice,
          audioPath: `/uploads/${filename}`,
          duration: Number.isFinite(final.duration) && final.duration > 0 ? final.duration : offset,
          words,
          segments,
          anchorAudio,
          warnings,
        };
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        warnings.push(`${engine.provider}: ${lastError}`);
      }
    }
    throw new Error(`Ses üretilemedi. ${lastError}`);
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

