import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import type { Workspace } from "@prisma/client";
import { BROLL, CARD, brollForDraft, introCard, outroCard } from "@/lib/bulletin/card";
import type { BulletinScript } from "@/lib/bulletin/script";
import type { BulletinDraft } from "@/lib/bulletin/select";
import { buildBulletinAss } from "@/lib/bulletin/subtitles";
import { turkishLongDate } from "@/lib/bulletin/time";
import type { SegmentTiming, WordTiming } from "@/lib/bulletin/tts";
import { STORY_SIZE, buildFrameOverlay } from "@/lib/frame";
import { siteHost, withIdentityDefaults } from "@/lib/prompt";
import { REEL_X264_ARGS, absolutePublicFile, ffmpegAvailable, probe, requireFfmpeg, run } from "@/lib/video";

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");
const FPS = 30;

export type ComposeResult = {
  videoPath: string;
  coverPath: string;
  duration: number;
  brollKinds: string[];
  withAnchor: boolean;
};

function ffPath(file: string) {
  return file.replace(/\\/g, "/");
}

/** Görsel için Ken Burns (zoompan): çift indekste yaklaş, tekte uzaklaş. */
function imageChain(index: number, width: number, height: number, durationSec: number, zoomIn: boolean) {
  const frames = Math.max(2, Math.round(durationSec * FPS));
  const zoom = zoomIn ? `1+0.12*on/${frames}` : `1.12-0.12*on/${frames}`;
  return (
    `[${index}:v]scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,crop=${width * 2}:${height * 2},` +
    `zoompan=z='${zoom}':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=${FPS},` +
    `trim=duration=${durationSec.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p`
  );
}

/** Haber segmentlerinde spiker PiP kutusu (b-roll sağ alt köşesi). */
export const PIP = {
  width: 300,
  height: 400,
  border: 3,
  borderColor: "#d4a017",
  left: BROLL.left + BROLL.width - 300 - 2 * 3 - 20,
  top: BROLL.top + BROLL.height - 400 - 2 * 3 - 20,
};

/** Spiker akışından belirli bir zaman aralığını alıp verilen kutuya sığdırır. */
function anchorSegmentChain(startSec: number, durationSec: number, width: number, height: number) {
  const end = startSec + durationSec;
  return (
    `trim=start=${startSec.toFixed(3)}:end=${end.toFixed(3)},setpts=PTS-STARTPTS,` +
    `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},` +
    `tpad=stop_mode=clone:stop_duration=${durationSec.toFixed(3)},trim=duration=${durationSec.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p`
  );
}

function videoChain(index: number, width: number, height: number, durationSec: number) {
  return (
    `[${index}:v]trim=duration=${durationSec.toFixed(3)},setpts=PTS-STARTPTS,` +
    `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${FPS},` +
    `tpad=stop_mode=clone:stop_duration=${durationSec.toFixed(3)},trim=duration=${durationSec.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p`
  );
}

export async function composeBulletinVideo(input: {
  bulletinId: string;
  date: string;
  workspace: Workspace;
  script: BulletinScript;
  drafts: BulletinDraft[];
  audioPath: string;
  audioDuration: number;
  words: WordTiming[];
  segments: SegmentTiming[];
  /** Dudak senkronlu spiker videosu (ses zaman çizgisiyle hizalı). Yoksa marka kartı kullanılır. */
  anchorVideoPath?: string;
  anchorName?: string;
}): Promise<ComposeResult> {
  if (!(await ffmpegAvailable())) {
    throw new Error("ffmpeg yok, bülten videosu üretilemedi. Sunucuya ffmpeg kur.");
  }
  await mkdir(UPLOAD_DIR, { recursive: true });
  const tmp = await mkdtemp(path.join(os.tmpdir(), "bulten-video-"));
  try {
    const identity = withIdentityDefaults(input.workspace);
    const longDate = turkishLongDate(input.date);
    const host = siteHost(input.workspace.siteUrl || "");
    const anchorFile = input.anchorVideoPath ? absolutePublicFile(input.anchorVideoPath) : "";
    const withAnchor = Boolean(anchorFile);

    // Segment süreleri: bir sonraki segmentin başlangıcına kadar (boşluk dahil)
    const total = Math.max(input.audioDuration, input.segments[input.segments.length - 1]?.end || 0);
    const durations = input.segments.map((segment, index) =>
      Math.max(0.5, (index + 1 < input.segments.length ? input.segments[index + 1].start : total) - segment.start),
    );

    // Girdi dosyaları
    const inputs: string[] = [];
    const chains: string[] = [];
    const brollKinds: string[] = [];
    let imageToggle = 0;

    // Spiker videosu tüm segmentler için tek girdi; her segment kendi zaman aralığını alır.
    // Girdi sırası: [segment kaynakları...] [çerçeve] [ses] [spiker]
    const anchorChains: string[] = [];
    let inputCount = 0;

    for (let i = 0; i < input.segments.length; i += 1) {
      const segment = input.segments[i];
      const duration = durations[i];
      if (segment.kind === "intro" || segment.kind === "outro") {
        if (withAnchor) {
          // Spiker tam pencere; kaynak girdi yok, spiker akışı sonradan bağlanır.
          chains.push(`color=c=black:s=${STORY_SIZE.width}x${STORY_SIZE.height}:r=${FPS}:d=${duration.toFixed(3)}[bg${i}]`);
          anchorChains.push(
            `[an${i}]${anchorSegmentChain(segment.start, duration, CARD.width, CARD.height)}[av${i}]`,
            `[bg${i}][av${i}]overlay=${CARD.left}:${CARD.top}:shortest=1[f${i}]`,
          );
          brollKinds.push("spiker");
          continue;
        }
        const png =
          segment.kind === "intro" ? await introCard(identity.brand, longDate) : await outroCard(identity.brand, host);
        const file = path.join(tmp, `${segment.kind}.png`);
        await writeFile(file, png);
        inputs.push("-framerate", String(FPS), "-i", file);
        chains.push(`${imageChain(inputCount, CARD.width, CARD.height, duration, segment.kind === "intro")}[v${i}]`);
        inputCount += 1;
        chains.push(`color=c=black:s=${STORY_SIZE.width}x${STORY_SIZE.height}:r=${FPS}:d=${duration.toFixed(3)}[bg${i}]`);
        chains.push(`[bg${i}][v${i}]overlay=${CARD.left}:${CARD.top}:shortest=1[f${i}]`);
        brollKinds.push("kart");
        continue;
      }
      const draft = input.drafts.find((item) => item.id === segment.draftId);
      const broll = draft ? await brollForDraft(draft) : null;
      if (broll?.kind === "video") {
        inputs.push("-i", broll.file);
        chains.push(`${videoChain(inputCount, BROLL.width, BROLL.height, duration)}[v${i}]`);
        brollKinds.push("video");
      } else {
        const file = path.join(tmp, `broll-${i}.jpg`);
        await writeFile(file, broll?.buffer || Buffer.alloc(0));
        inputs.push("-framerate", String(FPS), "-i", file);
        chains.push(`${imageChain(inputCount, BROLL.width, BROLL.height, duration, imageToggle % 2 === 0)}[v${i}]`);
        imageToggle += 1;
        brollKinds.push("görsel");
      }
      inputCount += 1;
      chains.push(`color=c=black:s=${STORY_SIZE.width}x${STORY_SIZE.height}:r=${FPS}:d=${duration.toFixed(3)}[bg${i}]`);
      if (withAnchor) {
        // b-roll + sağ altta PiP spiker
        chains.push(`[bg${i}][v${i}]overlay=${BROLL.left}:${BROLL.top}:shortest=1[fb${i}]`);
        anchorChains.push(
          `[an${i}]${anchorSegmentChain(segment.start, duration, PIP.width, PIP.height)},pad=${PIP.width + 2 * PIP.border}:${PIP.height + 2 * PIP.border}:${PIP.border}:${PIP.border}:color=${PIP.borderColor}[av${i}]`,
          `[fb${i}][av${i}]overlay=${PIP.left}:${PIP.top}[f${i}]`,
        );
      } else {
        chains.push(`[bg${i}][v${i}]overlay=${BROLL.left}:${BROLL.top}:shortest=1[f${i}]`);
      }
    }

    const frameIndex = inputCount;
    const audioIndex = frameIndex + 1;
    const anchorIndex = audioIndex + 1;
    const overlay = await buildFrameOverlay("story", `Akşam Bülteni · ${longDate}`);
    const overlayFile = path.join(tmp, "frame.png");
    await writeFile(overlayFile, overlay);
    inputs.push("-i", overlayFile);
    inputs.push("-i", absolutePublicFile(input.audioPath));
    if (withAnchor) {
      inputs.push("-i", anchorFile);
      const outs = input.segments.map((_, i) => `[an${i}]`).join("");
      chains.push(`[${anchorIndex}:v]fps=${FPS},format=yuv420p,split=${input.segments.length}${outs}`);
      chains.push(...anchorChains);
    }

    const ass = buildBulletinAss({
      script: input.script,
      words: input.words,
      segments: input.segments,
      totalDuration: total,
      labels: withAnchor
        ? {
            intro: `${identity.brand} · Akşam Bülteni · ${longDate}`,
            outro: host ? `Detaylar ${host} sitesinde\nİyi akşamlar` : `${identity.brand}\nİyi akşamlar`,
            anchor: input.anchorName || "",
          }
        : undefined,
    });
    await writeFile(path.join(tmp, "subs.ass"), ass, "utf8");

    const concatInputs = input.segments.map((_, i) => `[f${i}]`).join("");
    chains.push(`${concatInputs}concat=n=${input.segments.length}:v=1:a=0,format=yuv420p[body]`);
    chains.push(`[${frameIndex}:v]format=rgba[frame]`);
    chains.push(`[body][frame]overlay=0:0:format=auto[framed]`);
    chains.push(`[framed]ass=subs.ass,format=yuv420p[out]`);

    const filename = `bulten-${input.bulletinId}-${Date.now()}.mp4`;
    const output = path.join(UPLOAD_DIR, filename);
    const { ffmpeg } = await requireFfmpeg();
    await run(
      ffmpeg,
      [
        "-y",
        ...inputs,
        "-filter_complex",
        chains.join(";"),
        "-map",
        "[out]",
        "-map",
        `${audioIndex}:a`,
        "-t",
        total.toFixed(3),
        ...REEL_X264_ARGS,
        "-shortest",
        ffPath(output),
      ],
      600000,
      { cwd: tmp },
    );

    const check = await probe(output);
    if (!Number.isFinite(check.duration) || check.duration < 5) {
      await rm(output, { force: true }).catch(() => undefined);
      throw new Error("Bülten videosu geçersiz süre üretti");
    }

    // Kapak: ilk haber segmentinin ortası
    const firstItem = input.segments.find((segment) => segment.kind === "item");
    const coverAt = firstItem ? firstItem.start + Math.min(1.5, durations[firstItem.segment] / 2) : 1;
    const coverName = `bulten-${input.bulletinId}-kapak.jpg`;
    const coverFile = path.join(UPLOAD_DIR, coverName);
    await run(ffmpeg, ["-y", "-ss", coverAt.toFixed(2), "-i", output, "-frames:v", "1", "-update", "1", "-q:v", "3", coverFile], 60000).catch(
      () => undefined,
    );

    return {
      videoPath: `/uploads/${filename}`,
      coverPath: `/uploads/${coverName}`,
      duration: check.duration,
      brollKinds,
      withAnchor,
    };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}
