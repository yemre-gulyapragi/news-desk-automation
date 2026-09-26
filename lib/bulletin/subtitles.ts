import type { AnchorRole, BulletinScript, SegmentKind } from "@/lib/bulletin/script";
import type { SegmentTiming, WordTiming } from "@/lib/bulletin/tts";
import { FULL } from "@/lib/bulletin/card";

const CENTER_X = FULL.width / 2;
/** Kelime kelime altyazının dikey merkezi. */
const SUBTITLE_Y = 1190;
/** Spiker adı etiketi (manşet bandının hemen üstü). */
const NAME_Y = 1296;
/** Manşet / giriş / kapanış bandının dikey merkezi (Reels alt arayüzünün üstünde). */
const BAND_Y = 1410;

/** Segment başına ekranda ne var: konuşan spiker, haber görüntüsü veya marka kartı. */
export type SegmentVisual = "anchor" | "broll" | "card";

export function subtitleFont() {
  return process.platform === "win32" ? "Arial" : "DejaVu Sans";
}

function assTime(seconds: number) {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.floor((clamped - Math.floor(clamped)) * 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function escapeAss(text: string) {
  return text.replace(/\\/g, "\\\\").replace(/\{/g, "(").replace(/\}/g, ")").replace(/\n/g, "\\N");
}

function wrapText(text: string, maxChars = 28, maxLines = 3) {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (current && next.length > maxChars) {
      lines.push(current);
      current = word;
    } else current = next;
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    const merged = lines.slice(maxLines - 1).join(" ");
    return [
      ...lines.slice(0, maxLines - 1),
      merged.length > maxChars + 4 ? `${merged.slice(0, maxChars + 2).trim().replace(/[,;:\-–]$/, "")}…` : merged,
    ];
  }
  return lines;
}

function karaokeLine(words: WordTiming[], nextStart: number) {
  if (!words.length) return "";
  const parts = words.map((word, index) => {
    const following = index + 1 < words.length ? words[index + 1].start : Math.max(word.end, nextStart);
    const cs = Math.max(5, Math.round((following - word.start) * 100));
    return `{\\kf${cs}}${escapeAss(word.word)}`;
  });
  return parts.join(" ");
}

/** Uzun satırı iki parçaya böler; her parça ayrı altyazı olarak gösterilir. */
function chunkWords(words: WordTiming[], maxChars = 30) {
  const chunks: WordTiming[][] = [];
  let current: WordTiming[] = [];
  let length = 0;
  for (const word of words) {
    if (current.length && length + word.word.length + 1 > maxChars) {
      chunks.push(current);
      current = [];
      length = 0;
    }
    current.push(word);
    length += word.word.length + 1;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export function buildBulletinAss(input: {
  script: BulletinScript;
  words: WordTiming[];
  segments: SegmentTiming[];
  totalDuration: number;
  visuals: SegmentVisual[];
  names: Partial<Record<AnchorRole, string>>;
  /** Spikerli girişte bantta görünür: marka · akşam bülteni · tarih */
  introText: string;
  /** Kapanışta bir kez görünür: "Detaylar ... sitesinde / İyi akşamlar" */
  outroText: string;
}) {
  const font = subtitleFont();
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${FULL.width}
PlayResY: ${FULL.height}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Band,${font},54,&H00FFFFFF,&H00FFFFFF,&H10150C63,&H10150C63,-1,0,0,0,100,100,0,0,3,16,0,5,90,90,0,1
Style: Sub,${font},54,&H0017A0D4,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,5,2,5,90,90,0,1
Style: Name,${font},34,&H00141414,&H00141414,&H0017A0D4,&H0017A0D4,-1,0,0,0,100,100,1,0,3,10,0,5,0,0,0,1
Style: Tag,${font},32,&H00FFFFFF,&H00FFFFFF,&H10150C63,&H10150C63,-1,0,0,0,100,100,2,0,3,10,0,9,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events: string[] = [];
  const segmentEnd = (index: number) =>
    index + 1 < input.segments.length ? input.segments[index + 1].start : input.totalDuration;
  const band = (start: number, end: number, text: string) =>
    events.push(
      `Dialogue: 1,${assTime(start)},${assTime(end)},Band,,0,0,0,,{\\an5\\pos(${CENTER_X},${BAND_Y})}${wrapText(text)
        .map(escapeAss)
        .join("\\N")}`,
    );

  // Giriş ve kapanış: marka kartı varsa yazı kartta; yoksa (spikerler kamerada) tüm grup boyunca tek bant.
  const groups: { kind: SegmentKind; text: string }[] = [
    { kind: "intro", text: input.introText },
    { kind: "outro", text: input.outroText },
  ];
  for (const group of groups) {
    const indexes = input.segments.map((segment, i) => (segment.kind === group.kind ? i : -1)).filter((i) => i >= 0);
    if (!indexes.length || !group.text) continue;
    if (indexes.some((i) => input.visuals[i] === "card")) continue;
    band(input.segments[indexes[0]].start, segmentEnd(indexes[indexes.length - 1]), group.text);
  }

  // Haberler: manşet bandı kamera + dış ses boyunca, sıra etiketi sağ üstte
  input.script.items.forEach((item, itemIndex) => {
    const indexes = input.segments.map((segment, i) => (segment.index === itemIndex && (segment.kind === "cam" || segment.kind === "vo") ? i : -1)).filter((i) => i >= 0);
    if (!indexes.length) return;
    const start = input.segments[indexes[0]].start;
    const end = segmentEnd(indexes[indexes.length - 1]);
    band(start, end, item.headline || item.line1);
    events.push(
      `Dialogue: 1,${assTime(start)},${assTime(end)},Tag,,0,0,0,,{\\an9\\pos(${FULL.width - 40},${70})} ${itemIndex + 1} / ${input.script.items.length} `,
    );
  });

  input.segments.forEach((segment, index) => {
    const end = segmentEnd(index);
    // Kamerada konuşan spikerin adı
    const name = input.names[segment.role];
    if (input.visuals[index] === "anchor" && name) {
      events.push(
        `Dialogue: 2,${assTime(segment.start)},${assTime(end)},Name,,0,0,0,,{\\an5\\pos(${CENTER_X},${NAME_Y})} ${escapeAss(name)} `,
      );
    }
    // Kelime kelime altyazı yalnızca haber cümlelerinde; giriş/kapanış yazısı bantta/kartta zaten var
    if (segment.kind !== "cam" && segment.kind !== "vo") return;
    const words = input.words.filter((word) => word.segment === index);
    const chunks = chunkWords(words);
    chunks.forEach((chunk, chunkIndex) => {
      const chunkStart = chunk[0].start;
      const chunkEnd = chunkIndex + 1 < chunks.length ? chunks[chunkIndex + 1][0].start : end;
      events.push(
        `Dialogue: 3,${assTime(chunkStart)},${assTime(chunkEnd)},Sub,,0,0,0,,{\\an5\\pos(${CENTER_X},${SUBTITLE_Y})}${karaokeLine(chunk, chunkEnd)}`,
      );
    });
  });

  return `${header}${events.join("\n")}\n`;
}
