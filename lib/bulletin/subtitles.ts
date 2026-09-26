import type { BulletinScript } from "@/lib/bulletin/script";
import { wordCount } from "@/lib/bulletin/script";
import type { SegmentTiming, WordTiming } from "@/lib/bulletin/tts";
import { STORY_PHOTO } from "@/lib/frame";
import { BROLL } from "@/lib/bulletin/card";

const PLAY_W = 1080;
const PLAY_H = 1920;
const CENTER_X = STORY_PHOTO.left + STORY_PHOTO.width / 2;
/** Manşet kutusunun dikey merkezi (b-roll altı). */
const HEADLINE_Y = BROLL.top + BROLL.height + 110;
/** Kelime altyazısının dikey merkezi. */
const SUBTITLE_Y = STORY_PHOTO.top + STORY_PHOTO.height - 130;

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

function wrapHeadline(text: string, maxChars = 26, maxLines = 3) {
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

export function buildBulletinAss(input: {
  script: BulletinScript;
  words: WordTiming[];
  segments: SegmentTiming[];
  totalDuration: number;
  /** Spikerli düzen: giriş/kapanışta tam ekran spiker üstüne marka ve site etiketi, PiP altına spiker adı. */
  labels?: { intro?: string; outro?: string; anchor?: string };
}) {
  const font = subtitleFont();
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${PLAY_W}
PlayResY: ${PLAY_H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Headline,${font},56,&H00FFFFFF,&H00FFFFFF,&H00000000,&H6E000000,-1,0,0,0,100,100,0,0,3,12,0,5,110,110,0,1
Style: Sub,${font},50,&H0017A0D4,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,4,1,5,110,110,0,1
Style: Tag,${font},34,&H00FFFFFF,&H00FFFFFF,&H00000000,&H000C0C63,-1,0,0,0,100,100,2,0,3,10,0,5,0,0,0,1
Style: Label,${font},40,&H00FFFFFF,&H00FFFFFF,&H00000000,&H6E000000,-1,0,0,0,100,100,1,0,3,12,0,5,110,110,0,1
Style: Name,${font},26,&H00FFFFFF,&H00FFFFFF,&H00000000,&H000C0C63,-1,0,0,0,100,100,1,0,3,8,0,5,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events: string[] = [];
  const segmentEnd = (index: number) =>
    index + 1 < input.segments.length ? input.segments[index + 1].start : input.totalDuration;

  input.segments.forEach((segment, index) => {
    const end = segmentEnd(index);
    const words = input.words.filter((word) => word.segment === index);

    if (segment.kind === "item") {
      const itemIndex = input.script.items.findIndex((it) => it.draftId === segment.draftId);
      const item = itemIndex >= 0 ? input.script.items[itemIndex] : null;
      if (item) {
        const lines = wrapHeadline(item.headline || item.line1);
        events.push(
          `Dialogue: 1,${assTime(segment.start)},${assTime(end)},Headline,,0,0,0,,{\\an5\\pos(${CENTER_X},${HEADLINE_Y})}${lines.map(escapeAss).join("\\N")}`,
        );
        events.push(
          `Dialogue: 1,${assTime(segment.start)},${assTime(end)},Tag,,0,0,0,,{\\an5\\pos(${STORY_PHOTO.left + 90},${BROLL.top + 40})} ${itemIndex + 1} / ${input.script.items.length} `,
        );
        if (input.labels?.anchor) {
          // PiP kutusunun hemen altında spiker adı (kutu: sağ alt köşe, 300x400 + kenar)
          const pipCenterX = BROLL.left + BROLL.width - 20 - 153;
          events.push(
            `Dialogue: 1,${assTime(segment.start)},${assTime(end)},Name,,0,0,0,,{\\an5\\pos(${pipCenterX},${BROLL.top + BROLL.height - 8})} ${escapeAss(input.labels.anchor)} `,
          );
        }
        // cümleleri ayrı satır olarak göster
        const split = wordCount(item.line1);
        const first = words.slice(0, split);
        const second = words.slice(split);
        for (const chunk of [first, second]) {
          if (!chunk.length) continue;
          const chunkStart = chunk[0].start;
          const chunkEnd = chunk === first && second.length ? second[0].start : end;
          events.push(
            `Dialogue: 2,${assTime(chunkStart)},${assTime(chunkEnd)},Sub,,0,0,0,,{\\an5\\pos(${CENTER_X},${SUBTITLE_Y})}${karaokeLine(chunk, chunkEnd)}`,
          );
        }
        return;
      }
    }

    if (input.labels && (segment.kind === "intro" || segment.kind === "outro")) {
      const label = segment.kind === "intro" ? input.labels.intro : input.labels.outro;
      if (label) {
        events.push(
          `Dialogue: 1,${assTime(segment.start)},${assTime(end)},Label,,0,0,0,,{\\an5\\pos(${CENTER_X},${STORY_PHOTO.top + 90})} ${escapeAss(label)} `,
        );
      }
    }

    // Kapanış yazısı kartta/etikette zaten var; altyazıda ikinci kez gösterilmez.
    if (words.length && segment.kind !== "outro") {
      events.push(
        `Dialogue: 2,${assTime(words[0].start)},${assTime(end)},Sub,,0,0,0,,{\\an5\\pos(${CENTER_X},${SUBTITLE_Y})}${karaokeLine(words, end)}`,
      );
    }
  });

  return `${header}${events.join("\n")}\n`;
}
