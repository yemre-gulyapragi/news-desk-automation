import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import type { Workspace } from "@prisma/client";
import { FULL, brollForDraft, introCard, logoBug, outroCard } from "@/lib/bulletin/card";
import type { AnchorRole, BulletinScript } from "@/lib/bulletin/script";
import type { BulletinDraft } from "@/lib/bulletin/select";
import { buildBulletinAss, type SegmentVisual } from "@/lib/bulletin/subtitles";
import { turkishLongDate } from "@/lib/bulletin/time";
import { isOnCamera, type AnchorClip, type SegmentTiming, type WordTiming } from "@/lib/bulletin/tts";
import { siteHost, withIdentityDefaults } from "@/lib/prompt";
import { REEL_X264_ARGS, absolutePublicFile, ffmpegAvailable, probe, requireFfmpeg, run } from "@/lib/video";

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");
const FPS = 30;
const W = FULL.width;
const H = FULL.height;

export type ComposeAnchor = { videoPath: string; clips: AnchorClip[]; name: string };

export type ComposeResult = {
  videoPath: string;
  coverPath: string;
  duration: number;
  /** Haber başına kullanılan görüntü: video / foto / kart */
  brollKinds: string[];
  /** Videoda gerçekten konuşan spikerler */
  anchorRoles: AnchorRole[];
};

type Visual =
  | { type: "anchor"; role: AnchorRole; clipStart: number }
  | { type: "broll"; draftId: string }
  | { type: "card"; which: "intro" | "outro" };

type Shot = { visual: Visual; start: number; duration: number };

function ffPath(file: string) {
  return file.replace(/\\/g, "/");
}

/** Görsel için hafif yakınlaşma (Ken Burns): çift indekste yaklaş, tekte uzaklaş. */
function imageChain(index: number, durationSec: number, zoomIn: boolean) {
  const frames = Math.max(2, Math.round(durationSec * FPS));
  const zoom = zoomIn ? `1+0.08*on/${frames}` : `1.08-0.08*on/${frames}`;
  return (
    `[${index}:v]scale=${Math.round(W * 1.5)}:${Math.round(H * 1.5)}:force_original_aspect_ratio=increase,crop=${Math.round(W * 1.5)}:${Math.round(H * 1.5)},` +
    `zoompan=z='${zoom}':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=${FPS},` +
    `trim=duration=${durationSec.toFixed(3)},setpts=PTS-STARTPTS,setsar=1,format=yuv420p`
  );
}

/** Haber videosu tam ekran: bulanık, karartılmış kopya arka planda, videonun tamamı ortada. */
function videoChain(index: number, durationSec: number, label: string) {
  const d = durationSec.toFixed(3);
  return [
    `[${index}:v]trim=duration=${d},setpts=PTS-STARTPTS,fps=${FPS},split=2[${label}b][${label}f]`,
    `[${label}b]scale=${W / 4}:${H / 4}:force_original_aspect_ratio=increase,crop=${W / 4}:${H / 4},boxblur=10:2,eq=brightness=-0.18,scale=${W}:${H},setsar=1[${label}bb]`,
    `[${label}f]scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1[${label}ff]`,
    `[${label}bb][${label}ff]overlay=(W-w)/2:(H-h)/2,tpad=stop_mode=clone:stop_duration=${d},trim=duration=${d},setpts=PTS-STARTPTS,format=yuv420p[${label}]`,
  ];
}

/** Spiker videosundan bu parçanın aralığını alır, tam ekrana doldurur. */
function anchorChain(source: string, startSec: number, durationSec: number, label: string) {
  const end = startSec + durationSec;
  return (
    `[${source}]trim=start=${startSec.toFixed(3)}:end=${end.toFixed(3)},setpts=PTS-STARTPTS,` +
    `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${FPS},` +
    `tpad=stop_mode=clone:stop_duration=${durationSec.toFixed(3)},trim=duration=${durationSec.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p[${label}]`
  );
}

function sameVisual(a: Visual, b: Visual) {
  if (a.type === "broll" && b.type === "broll") return a.draftId === b.draftId;
  if (a.type === "card" && b.type === "card") return a.which === b.which;
  return false;
}

/**
 * Parçaları çekimlere çevirir: spiker kamerada (videosu varsa), dış ses ve spikeri olmayan kamera
 * parçaları haber görüntüsü, spikersiz giriş/kapanış marka kartı. Aynı görüntü art arda gelirse tek çekim.
 */
function planShots(segments: SegmentTiming[], durations: number[], anchors: Partial<Record<AnchorRole, ComposeAnchor>>) {
  const visuals: SegmentVisual[] = [];
  const shots: Shot[] = [];
  segments.forEach((segment, i) => {
    const clip = anchors[segment.role]?.clips.find((item) => item.segment === segment.segment);
    let visual: Visual;
    if (isOnCamera(segment.kind) && clip) visual = { type: "anchor", role: segment.role, clipStart: clip.start };
    else if (segment.kind === "cam" || segment.kind === "vo") visual = { type: "broll", draftId: segment.draftId };
    else visual = { type: "card", which: segment.kind === "intro" ? "intro" : "outro" };
    visuals.push(visual.type);
    const last = shots[shots.length - 1];
    if (last && sameVisual(last.visual, visual)) last.duration += durations[i];
    else shots.push({ visual, start: segment.start, duration: durations[i] });
  });
  return { shots, visuals };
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
  /** Dudak senkronlu spiker videoları; clips spiker videosundaki parça aralıkları. */
  anchors: Partial<Record<AnchorRole, ComposeAnchor>>;
}): Promise<ComposeResult> {
  if (!(await ffmpegAvailable())) {
    throw new Error("ffmpeg yok, bülten videosu üretilemedi. Sunucuya ffmpeg kur.");
  }
  if (!input.segments.length) throw new Error("Ses zaman çizelgesi yok; bülteni yeniden üret.");
  await mkdir(UPLOAD_DIR, { recursive: true });
  const tmp = await mkdtemp(path.join(os.tmpdir(), "bulten-video-"));
  try {
    const identity = withIdentityDefaults(input.workspace);
    const longDate = turkishLongDate(input.date);
    const host = siteHost(input.workspace.siteUrl || "");

    // Segment süresi: bir sonraki segmentin başlangıcına kadar (sessizlik dahil)
    const total = Math.max(input.audioDuration, input.segments[input.segments.length - 1]?.end || 0);
    const durations = input.segments.map((segment, index) =>
      Math.max(0.3, (index + 1 < input.segments.length ? input.segments[index + 1].start : total) - segment.start),
    );
    const { shots, visuals } = planShots(input.segments, durations, input.anchors);

    const inputs: string[] = [];
    const chains: string[] = [];
    const brollByDraft = new Map<string, string>();
    let inputCount = 0;
    let imageToggle = 0;
    const addInput = (args: string[]) => {
      inputs.push(...args);
      inputCount += 1;
      return inputCount - 1;
    };

    // Spiker videoları: rol başına tek girdi, kullanım sayısı kadar bölünür
    const anchorUses: Record<string, string[]> = {};
    const anchorInputs: Partial<Record<AnchorRole, number>> = {};
    for (const shot of shots) {
      if (shot.visual.type !== "anchor") continue;
      const role = shot.visual.role;
      if (anchorInputs[role] === undefined) {
        anchorInputs[role] = addInput(["-i", absolutePublicFile(input.anchors[role]!.videoPath)]);
        anchorUses[role] = [];
      }
    }

    for (let k = 0; k < shots.length; k += 1) {
      const shot = shots[k];
      const label = `f${k}`;
      if (shot.visual.type === "anchor") {
        const role = shot.visual.role;
        const source = `a${role}${anchorUses[role].length}`;
        anchorUses[role].push(source);
        chains.push(anchorChain(source, shot.visual.clipStart, shot.duration, label));
        continue;
      }
      if (shot.visual.type === "card") {
        const png = shot.visual.which === "intro" ? await introCard(identity.brand, longDate) : await outroCard(identity.brand, host);
        const file = path.join(tmp, `${shot.visual.which}-${k}.png`);
        await writeFile(file, png);
        const index = addInput(["-framerate", String(FPS), "-i", file]);
        chains.push(`${imageChain(index, shot.duration, shot.visual.which === "intro")}[${label}]`);
        continue;
      }
      const draft = input.drafts.find((item) => item.id === (shot.visual as { draftId: string }).draftId);
      const broll = draft ? await brollForDraft(draft) : null;
      if (draft) brollByDraft.set(draft.id, broll?.kind === "video" ? "video" : broll?.kind === "photo" ? "foto" : "kart");
      if (broll?.kind === "video") {
        const index = addInput(["-i", broll.file]);
        chains.push(...videoChain(index, shot.duration, label));
      } else {
        const file = path.join(tmp, `broll-${k}.jpg`);
        await writeFile(file, broll?.buffer || Buffer.alloc(0));
        const index = addInput(["-framerate", String(FPS), "-i", file]);
        chains.push(`${imageChain(index, shot.duration, imageToggle % 2 === 0)}[${label}]`);
        imageToggle += 1;
      }
    }

    for (const role of Object.keys(anchorInputs) as AnchorRole[]) {
      const uses = anchorUses[role];
      chains.unshift(`[${anchorInputs[role]}:v]fps=${FPS},format=yuv420p,split=${uses.length}${uses.map((use) => `[${use}]`).join("")}`);
    }

    const wordmark = host ? host.replace(/\.(com|net|org|info)(\.tr)?$/i, "") : identity.brand;
    const logoFile = path.join(tmp, "logo.png");
    await writeFile(logoFile, await logoBug(wordmark));
    const logoIndex = addInput(["-i", logoFile]);
    const audioIndex = addInput(["-i", absolutePublicFile(input.audioPath)]);

    const names: Partial<Record<AnchorRole, string>> = {};
    for (const role of Object.keys(input.anchors) as AnchorRole[]) names[role] = input.anchors[role]?.name || "";
    const ass = buildBulletinAss({
      script: input.script,
      words: input.words,
      segments: input.segments,
      totalDuration: total,
      visuals,
      names,
      introText: `${identity.brand} · Akşam Bülteni\n${longDate}`,
      outroText: host ? `Detaylar ${host} sitesinde\nİyi akşamlar` : "Detaylar sitemizde\nİyi akşamlar",
    });
    await writeFile(path.join(tmp, "subs.ass"), ass, "utf8");

    chains.push(`${shots.map((_, k) => `[f${k}]`).join("")}concat=n=${shots.length}:v=1:a=0,format=yuv420p[body]`);
    chains.push(`[${logoIndex}:v]format=rgba[logo]`);
    chains.push(`[body][logo]overlay=40:60:format=auto[branded]`);
    chains.push(`[branded]ass=subs.ass,format=yuv420p[out]`);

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
      900000,
      { cwd: tmp },
    );

    const check = await probe(output);
    if (!Number.isFinite(check.duration) || check.duration < 5) {
      await rm(output, { force: true }).catch(() => undefined);
      throw new Error("Bülten videosu geçersiz süre üretti");
    }

    // Kapak: ilk haber görüntüsünün ortası (yoksa ilk haber parçası)
    const firstVo = input.segments.find((segment) => segment.kind === "vo") || input.segments.find((segment) => segment.kind === "cam");
    const coverAt = firstVo ? firstVo.start + Math.min(1.2, (firstVo.end - firstVo.start) / 2) : 1;
    const coverName = `bulten-${input.bulletinId}-kapak.jpg`;
    const coverFile = path.join(UPLOAD_DIR, coverName);
    await run(ffmpeg, ["-y", "-ss", coverAt.toFixed(2), "-i", output, "-frames:v", "1", "-update", "1", "-q:v", "3", coverFile], 60000).catch(
      () => undefined,
    );

    const brollKinds = input.script.items.map((item) => brollByDraft.get(item.draftId) || "spiker");
    const anchorRoles = (Object.keys(anchorInputs) as AnchorRole[]).filter((role) => anchorUses[role]?.length);
    return {
      videoPath: `/uploads/${filename}`,
      coverPath: `/uploads/${coverName}`,
      duration: check.duration,
      brollKinds,
      anchorRoles,
    };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}
