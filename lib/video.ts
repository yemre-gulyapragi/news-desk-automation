import { spawn } from "child_process";
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { FETCH_HEADERS, findSourceVideo, isYoutubeUrl } from "@/lib/extract";
import { buildFrameOverlay, frameLayout } from "@/lib/frame";

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");
const MIN_SECONDS = 3;
const MAX_SECONDS = 90;
const MAX_DOWNLOAD_BYTES = 80 * 1024 * 1024;

export type VideoPick = {
  path: string;
  kind: "video";
  reason: string;
  remoteUrl: string;
};

let ffmpegCmd: string | null = null;
let ffprobeCmd: string | null = null;
let ytdlpCmd: string | null = null;

async function fileExists(file: string) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function walkFind(root: string, names: string[], depth = 0): Promise<string> {
  if (depth > 5 || !(await fileExists(root))) return "";
  try {
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(root, entry.name);
      if (entry.isFile() && names.includes(entry.name.toLowerCase())) return full;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const found = await walkFind(path.join(root, entry.name), names, depth + 1);
      if (found) return found;
    }
  } catch {
    return "";
  }
  return "";
}

export async function resolveBinary(names: string[], extraDirs: string[] = []) {
  const pathDirs = (process.env.PATH || process.env.Path || "").split(path.delimiter).filter(Boolean);
  const dirs = [
    ...extraDirs,
    ...pathDirs,
    path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Packages"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python312", "Scripts"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python311", "Scripts"),
    path.join(os.homedir(), ".local", "bin"),
    "/usr/local/bin",
    "C:\\ffmpeg\\bin",
  ];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (await fileExists(candidate)) return candidate;
    }
  }
  const winget = path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Packages");
  if (await fileExists(winget)) {
    const found = await walkFind(winget, names.map((name) => name.toLowerCase()));
    if (found) return found;
  }
  return names[0];
}

export function run(cmd: string, args: string[], timeoutMs = 120000, opts?: { cwd?: string; input?: string }) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, cwd: opts?.cwd });
    if (opts?.input !== undefined) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(opts.input);
    }
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${cmd} zaman aşımı`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      out += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      err += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out || err);
      else reject(new Error((err || out).slice(-2000) || `${cmd} ${code}`));
    });
  });
}

export async function ffmpegAvailable() {
  if (ffmpegCmd !== null) return Boolean(ffmpegCmd && ffprobeCmd);
  const ffmpeg = await resolveBinary(["ffmpeg.exe", "ffmpeg"]);
  const ffprobe = await resolveBinary(["ffprobe.exe", "ffprobe"], ffmpeg ? [path.dirname(ffmpeg)] : []);
  try {
    await run(ffmpeg, ["-hide_banner", "-version"], 15000);
    await run(ffprobe, ["-hide_banner", "-version"], 15000);
    ffmpegCmd = ffmpeg;
    ffprobeCmd = ffprobe;
  } catch {
    ffmpegCmd = "";
    ffprobeCmd = "";
  }
  return Boolean(ffmpegCmd && ffprobeCmd);
}

export async function ytdlpAvailable() {
  if (ytdlpCmd !== null) return Boolean(ytdlpCmd);
  const resolved = await resolveBinary(["yt-dlp.exe", "yt-dlp"]);
  try {
    await run(resolved, ["--version"], 15000);
    ytdlpCmd = resolved;
    return true;
  } catch {
    ytdlpCmd = "";
    return false;
  }
}

async function downloadYoutube(url: string, dest: string) {
  if (!(await ytdlpAvailable()) || !ytdlpCmd) {
    throw new Error("yt-dlp yok. YouTube haberi için sunucuya yt-dlp kur.");
  }
  const output = dest.replace(/\.bin$/i, ".%(ext)s");
  await run(
    ytdlpCmd,
    [
      "--no-playlist",
      "--no-warnings",
      "-f",
      "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b",
      "--merge-output-format",
      "mp4",
      "--max-filesize",
      String(MAX_DOWNLOAD_BYTES),
      "-o",
      output,
      url,
    ],
    180000,
  );
  const mp4 = dest.replace(/\.bin$/i, ".mp4");
  const found = await readFile(mp4)
    .then(() => mp4)
    .catch(() => dest);
  if (found !== dest) await copyFile(found, dest).catch(() => undefined);
  const check = await readFile(dest).catch(() => null);
  if (!check?.length) throw new Error("YouTube videosu indirilemedi");
}

export function isVideoAsset(item: { kind?: string; path?: string; reason?: string }) {
  return (
    item.kind === "video" ||
    /Kaynak videosu/i.test(item.reason || "") ||
    /\.(mp4|mov|m4v|webm)(\?|$)/i.test(item.path || "")
  );
}

export function publicVideoPath(filename: string) {
  return `/uploads/${filename}`;
}

export function absolutePublicFile(relPath: string) {
  return path.join(process.cwd(), "public", relPath.replace(/^\//, ""));
}

export async function requireFfmpeg() {
  if (!(await ffmpegAvailable()) || !ffmpegCmd || !ffprobeCmd) {
    throw new Error("ffmpeg/ffprobe bulunamadı");
  }
  return { ffmpeg: ffmpegCmd, ffprobe: ffprobeCmd };
}

/** transcodeToReel ile aynı Reels (1080x1920, h264/aac) kodek ayarları. */
export const REEL_X264_ARGS = [
  "-c:v",
  "libx264",
  "-profile:v",
  "high",
  "-level",
  "4.1",
  "-pix_fmt",
  "yuv420p",
  "-preset",
  "veryfast",
  "-crf",
  "23",
  "-g",
  "60",
  "-keyint_min",
  "30",
  "-sc_threshold",
  "0",
  "-bf",
  "2",
  "-movflags",
  "+faststart",
  "-c:a",
  "aac",
  "-b:a",
  "128k",
  "-ac",
  "2",
  "-ar",
  "48000",
];

export async function probe(file: string) {
  const { ffprobe } = await requireFfmpeg();
  const json = await run(ffprobe, [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    file,
  ]);
  const data = JSON.parse(json || "{}") as {
    format?: { duration?: string };
    streams?: { codec_type?: string; codec_name?: string }[];
  };
  const duration = Number(data.format?.duration || 0);
  const hasAudio = (data.streams || []).some((item) => item.codec_type === "audio");
  return { duration, hasAudio };
}

export async function transcodeToReel(inputFile: string, filename: string): Promise<string> {
  await mkdir(UPLOAD_DIR, { recursive: true });
  const output = path.join(UPLOAD_DIR, filename);
  const { duration, hasAudio } = await probe(inputFile);
  if (!Number.isFinite(duration) || duration < MIN_SECONDS) {
    throw new Error("Video 3 saniyeden kısa, Reels için uygun değil");
  }
  const trim = duration > MAX_SECONDS ? ["-t", String(MAX_SECONDS)] : [];
  const audioIn = hasAudio
    ? []
    : ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000"];
  const map = hasAudio ? [] : ["-shortest"];
  const { ffmpeg } = await requireFfmpeg();
  await run(
    ffmpeg,
    [
      "-y",
      "-i",
      inputFile,
      ...audioIn,
      ...trim,
      "-vf",
      "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p",
      "-c:v",
      "libx264",
      "-profile:v",
      "high",
      "-level",
      "4.1",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "veryfast",
      "-crf",
      "23",
      "-g",
      "60",
      "-keyint_min",
      "30",
      "-sc_threshold",
      "0",
      "-bf",
      "2",
      "-movflags",
      "+faststart",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ac",
      "2",
      "-ar",
      "48000",
      ...map,
      output,
    ],
    180000,
  );
  const check = await probe(output);
  if (!Number.isFinite(check.duration) || check.duration < MIN_SECONDS) {
    await rm(output, { force: true }).catch(() => undefined);
    throw new Error("Reels dönüşümü geçersiz süre üretti");
  }
  return publicVideoPath(filename);
}

export async function composeStillStoryVideo(jpeg: Buffer, filename: string) {
  if (!(await ffmpegAvailable())) {
    throw new Error("ffmpeg yok, sabit hikaye videosu üretilemedi");
  }
  await mkdir(UPLOAD_DIR, { recursive: true });
  const tmp = await mkdtemp(path.join(os.tmpdir(), "story-still-"));
  const jpegFile = path.join(tmp, "card.jpg");
  const output = path.join(UPLOAD_DIR, filename);
  try {
    await writeFile(jpegFile, jpeg);
    const { ffmpeg } = await requireFfmpeg();
    await run(
      ffmpeg,
      [
        "-y",
        "-loop",
        "1",
        "-i",
        jpegFile,
        "-f",
        "lavfi",
        "-i",
        "anullsrc=channel_layout=stereo:sample_rate=48000",
        "-t",
        "6",
        "-vf",
        "scale=1080:1920:force_original_aspect_ratio=disable,fps=30,format=yuv420p",
        "-c:v",
        "libx264",
        "-tune",
        "stillimage",
        "-profile:v",
        "high",
        "-level",
        "4.1",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-g",
        "60",
        "-keyint_min",
        "30",
        "-sc_threshold",
        "0",
        "-movflags",
        "+faststart",
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-shortest",
        output,
      ],
      120000,
    );
    const check = await probe(output);
    if (!Number.isFinite(check.duration) || check.duration < MIN_SECONDS) {
      await rm(output, { force: true }).catch(() => undefined);
      throw new Error("Sabit hikaye videosu geçersiz süre üretti");
    }
    return publicVideoPath(filename);
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function composeFramedVideo(
  inputFile: string,
  filename: string,
  kind: "feed" | "story",
  title: string,
) {
  if (!(await ffmpegAvailable())) {
    throw new Error("ffmpeg yok, çerçeveli video üretilemedi");
  }
  await mkdir(UPLOAD_DIR, { recursive: true });
  const { size, photo } = frameLayout(kind);
  const overlay = await buildFrameOverlay(kind, title);
  const tmp = await mkdtemp(path.join(os.tmpdir(), "frame-vid-"));
  const overlayFile = path.join(tmp, "overlay.png");
  const output = path.join(UPLOAD_DIR, filename);
  try {
    await writeFile(overlayFile, overlay);
    const { duration, hasAudio } = await probe(inputFile);
    if (!Number.isFinite(duration) || duration < MIN_SECONDS) {
      throw new Error("Video 3 saniyeden kısa, çerçeve için uygun değil");
    }
    const trim = duration > MAX_SECONDS ? ["-t", String(MAX_SECONDS)] : [];
    const audioIn = hasAudio
      ? []
      : ["-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000"];
    const map = hasAudio ? ["-map", "[out]", "-map", "0:a"] : ["-map", "[out]", "-shortest"];
    const filter = [
      `color=c=black:s=${size.width}x${size.height}:r=30[bg]`,
      `[0:v]scale=${photo.width}:${photo.height}:force_original_aspect_ratio=decrease,pad=${photo.width}:${photo.height}:(ow-iw)/2:(oh-ih)/2:black,fps=30,format=yuv420p[vid]`,
      `[bg][vid]overlay=${photo.left}:${photo.top}[base]`,
      `[1:v]format=rgba,fps=30[ov]`,
      `[base][ov]overlay=0:0:format=auto,format=yuv420p[out]`,
    ].join(";");
    const { ffmpeg } = await requireFfmpeg();
    await run(
      ffmpeg,
      [
        "-y",
        "-i",
        inputFile,
        "-i",
        overlayFile,
        ...audioIn,
        ...trim,
        "-filter_complex",
        filter,
        ...map,
        "-c:v",
        "libx264",
        "-profile:v",
        "high",
        "-level",
        "4.1",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-g",
        "60",
        "-keyint_min",
        "30",
        "-sc_threshold",
        "0",
        "-bf",
        "2",
        "-movflags",
        "+faststart",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-ac",
        "2",
        "-ar",
        "48000",
        output,
      ],
      180000,
    );
    const check = await probe(output);
    if (!Number.isFinite(check.duration) || check.duration < MIN_SECONDS) {
      await rm(output, { force: true }).catch(() => undefined);
      throw new Error("Çerçeveli video geçersiz süre üretti");
    }
    return publicVideoPath(filename);
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function resolveLocalVideoPath(item: { path?: string; remoteUrl?: string | null }) {
  const rel = String(item.path || "");
  if (rel && !/^https?:\/\//i.test(rel)) {
    const file = absolutePublicFile(rel);
    const exists = await readFile(file)
      .then(() => true)
      .catch(() => false);
    if (exists) return file;
  }
  const remote = videoSourceUrl(item);
  if (!remote) return "";
  const tmp = await mkdtemp(path.join(os.tmpdir(), "vid-src-"));
  const dest = path.join(tmp, "source.bin");
  await downloadVideo(remote, dest, remote);
  return dest;
}

async function downloadVideo(url: string, dest: string, pageUrl = "") {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch(url, {
      headers: {
        ...FETCH_HEADERS,
        Accept: "video/mp4,video/*,*/*;q=0.8",
        Referer: pageUrl || url,
      },
      redirect: "follow",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Video indirilemedi (${response.status})`);
    const length = Number(response.headers.get("content-length") || 0);
    if (length > MAX_DOWNLOAD_BYTES) throw new Error("Video 80 MB üstünde");
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 32 || buffer.length > MAX_DOWNLOAD_BYTES) {
      throw new Error("Video boyutu uygun değil");
    }
    await writeFile(dest, buffer);
  } finally {
    clearTimeout(timer);
  }
}

async function saveOriginalVideo(sourceFile: string, filename: string) {
  await mkdir(UPLOAD_DIR, { recursive: true });
  const output = path.join(UPLOAD_DIR, filename);
  await copyFile(sourceFile, output);
  return publicVideoPath(filename);
}

export async function pickSourceVideo(input: {
  draftId: string;
  sourceUrl?: string;
  sourceVideoUrl?: string;
}): Promise<VideoPick | null> {
  const remote = input.sourceVideoUrl || (input.sourceUrl ? await findSourceVideo(input.sourceUrl) : "");
  if (!remote) return null;

  const filename = `${input.draftId}-${Date.now()}-reel.mp4`;
  const tmp = await mkdtemp(path.join(os.tmpdir(), "reel-"));
  const sourceFile = path.join(tmp, "source.bin");
  try {
    if (isYoutubeUrl(remote)) {
      if (!(await ytdlpAvailable())) return null;
      await downloadYoutube(remote, sourceFile);
    } else {
      await downloadVideo(remote, sourceFile, input.sourceUrl || remote);
    }
    if (await ffmpegAvailable()) {
      try {
        const saved = await transcodeToReel(sourceFile, filename);
        return { path: saved, kind: "video", reason: "Kaynak videosu", remoteUrl: remote };
      } catch {
        const saved = await saveOriginalVideo(sourceFile, filename);
        return { path: saved, kind: "video", reason: "Kaynak videosu", remoteUrl: remote };
      }
    }
    const saved = await saveOriginalVideo(sourceFile, filename);
    return { path: saved, kind: "video", reason: "Kaynak videosu", remoteUrl: remote };
  } catch {
    if (isYoutubeUrl(remote)) return null;
    return { path: remote, kind: "video", reason: "Kaynak videosu", remoteUrl: remote };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function saveDraftVideo(draftId: string, buffer: Buffer): Promise<VideoPick> {
  const filename = `${draftId}-${Date.now()}-reel.mp4`;
  const tmp = await mkdtemp(path.join(os.tmpdir(), "reel-up-"));
  const sourceFile = path.join(tmp, "source.bin");
  try {
    await writeFile(sourceFile, buffer);
    if (await ffmpegAvailable()) {
      try {
        const saved = await transcodeToReel(sourceFile, filename);
        return { path: saved, kind: "video", reason: "Kaynak videosu", remoteUrl: "" };
      } catch {
        // orijinal dosyayı sakla
      }
    }
    const saved = await saveOriginalVideo(sourceFile, filename);
    return { path: saved, kind: "video", reason: "Kaynak videosu", remoteUrl: "" };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function readVideoFile(relPath: string) {
  if (/^https?:\/\//i.test(relPath)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetch(relPath, {
        headers: { ...FETCH_HEADERS, Accept: "video/mp4,video/*,*/*;q=0.8" },
        redirect: "follow",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Video okunamadı (${response.status})`);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length < 32 || buffer.length > MAX_DOWNLOAD_BYTES) {
        throw new Error("Video boyutu uygun değil");
      }
      return buffer;
    } finally {
      clearTimeout(timer);
    }
  }
  return readFile(absolutePublicFile(relPath));
}

export function videoSourceUrl(item: { path?: string; remoteUrl?: string | null }) {
  const remote = String(item.remoteUrl || "").trim();
  if (/^https:\/\//i.test(remote) && !/localhost|127\.0\.0\.1/i.test(remote)) return remote;
  const pathValue = String(item.path || "").trim();
  if (/^https:\/\//i.test(pathValue) && !/localhost|127\.0\.0\.1/i.test(pathValue)) return pathValue;
  return "";
}
