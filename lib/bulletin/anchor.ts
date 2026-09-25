import { access, mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import sharp from "sharp";
import { publicOrigin } from "@/lib/social-publish";
import { absolutePublicFile, probe, requireFfmpeg, resolveBinary, run } from "@/lib/video";

/** Baz spiker videoları: public/brand/anchor/{workspaceId}-secondary.mp4 (+ .faces.json) */
const ANCHOR_DIR = path.join(process.cwd(), "public", "brand", "anchor");
const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");
const SCRIPT = path.join(process.cwd(), "scripts", "wav2lip-anchor.py");
const BASE_FPS = 25;
const BASE_MAX_SECONDS = 60;
const INSTALL_CACHE_MS = 10 * 60 * 1000;

/** primary: ana kadın spiker (Kaggle, referans görsel). secondary: yedek erkek spiker (Wav2Lip, baz video). */
export type AnchorRole = "primary" | "secondary";

export type Wav2LipInstall = {
  ok: boolean;
  missing: string[];
  dir: string;
  python: string;
  checkpoint: string;
};

export type KaggleReadiness = { ok: boolean; missing: string[] };

export type AnchorStatus = {
  baseVideo: { exists: boolean; path: string; duration: number; width: number; height: number };
  facesCached: boolean;
  wav2lip: Wav2LipInstall;
  preparing: boolean;
  prepareError: string;
  prepareInfo: string;
  /** Yedek (Wav2Lip) spiker kullanılabilir mi */
  ready: boolean;
  primary: { exists: boolean; url: string };
  kaggle: KaggleReadiness;
};

export function primaryImagePath(workspaceId: string) {
  return path.join(ANCHOR_DIR, `${workspaceId}-primary.jpg`);
}

export function primaryImageUrl(workspaceId: string) {
  return `/brand/anchor/${workspaceId}-primary.jpg`;
}

/** Referans yüz görselini en fazla 1024 px jpeg olarak kaydeder. */
export async function savePrimaryImage(workspaceId: string, buffer: Buffer) {
  await mkdir(ANCHOR_DIR, { recursive: true });
  const meta = await sharp(buffer).rotate().metadata();
  if ((meta.width || 0) < 256 || (meta.height || 0) < 256) {
    throw new Error("Referans görsel en az 256x256 olmalı; yüz net ve kameraya dönük bir portre yükle.");
  }
  const jpeg = await sharp(buffer)
    .rotate()
    .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 92 })
    .toBuffer();
  await writeFile(primaryImagePath(workspaceId), jpeg);
  return primaryImageUrl(workspaceId);
}

export async function removePrimaryImage(workspaceId: string) {
  await rm(primaryImagePath(workspaceId), { force: true }).catch(() => undefined);
}

export function publicOriginIsHttps() {
  const origin = publicOrigin();
  return /^https:\/\//i.test(origin) && !/localhost|127\.0\.0\.1/i.test(origin);
}

/** Kaggle ana spiker için ön koşullar: iş anahtarı, referans görsel, genel HTTPS panel adresi. */
export async function kaggleReadiness(workspaceId: string, kaggleJobToken: string): Promise<KaggleReadiness> {
  const missing: string[] = [];
  if (!kaggleJobToken.trim()) missing.push("Kaggle iş anahtarı üretilmemiş (Yapay zeka API → Akşam bülteni)");
  if (!(await exists(primaryImagePath(workspaceId)))) missing.push("Ana spiker referans görseli yüklenmemiş");
  if (!publicOriginIsHttps()) missing.push("NEXT_PUBLIC_APP_URL genel HTTPS değil; Kaggle panele ulaşamaz");
  return { ok: missing.length === 0, missing };
}

const prepareState = new Map<string, { preparing: boolean; error: string; info: string }>();
let installCache: { at: number; value: Wav2LipInstall } | null = null;

async function exists(file: string) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

export function anchorBasePath(workspaceId: string, role: AnchorRole = "secondary") {
  return path.join(ANCHOR_DIR, `${workspaceId}-${role}.mp4`);
}

export function anchorFacesPath(workspaceId: string, role: AnchorRole = "secondary") {
  return `${anchorBasePath(workspaceId, role)}.faces.json`;
}

export function anchorPublicUrl(workspaceId: string, role: AnchorRole = "secondary") {
  return `/brand/anchor/${workspaceId}-${role}.mp4`;
}

function wav2lipEnv() {
  const dir = (process.env.WAV2LIP_DIR || "").trim();
  const checkpoint =
    (process.env.WAV2LIP_CHECKPOINT || "").trim() || (dir ? path.join(dir, "checkpoints", "wav2lip_gan.pth") : "");
  return { dir, checkpoint };
}

async function findWav2lipPython() {
  const explicit = (process.env.WAV2LIP_PYTHON || "").trim();
  const candidates = [explicit, (process.env.PYTHON_BIN || "").trim(), "python3", "python", "python.exe"].filter(Boolean);
  for (const name of candidates) {
    const resolved = await resolveBinary([name]);
    try {
      await run(resolved, ["-c", "import torch, cv2, librosa, numpy"], 60000);
      return resolved;
    } catch {
      // sonraki aday
    }
  }
  return "";
}

/** Wav2Lip kurulu ve çalıştırılabilir mi? Sonuç 10 dk önbelleklenir. */
export async function wav2lipInstall(force = false): Promise<Wav2LipInstall> {
  if (!force && installCache && Date.now() - installCache.at < INSTALL_CACHE_MS) return installCache.value;
  const { dir, checkpoint } = wav2lipEnv();
  const missing: string[] = [];
  if (!dir) missing.push("WAV2LIP_DIR tanımlı değil (.env)");
  else {
    if (!(await exists(path.join(dir, "models")))) missing.push(`Wav2Lip repo bulunamadı: ${dir}/models yok`);
    if (!(await exists(path.join(dir, "audio.py")))) missing.push(`${dir}/audio.py yok`);
    if (!(await exists(path.join(dir, "face_detection", "detection", "sfd", "s3fd.pth")))) {
      missing.push("face_detection/detection/sfd/s3fd.pth yok (yüz tespiti ağırlığı)");
    }
  }
  if (!checkpoint || !(await exists(checkpoint))) missing.push(`Checkpoint yok: ${checkpoint || "WAV2LIP_CHECKPOINT"}`);
  if (!(await exists(SCRIPT))) missing.push("scripts/wav2lip-anchor.py yok");
  const python = dir ? await findWav2lipPython() : "";
  if (dir && !python) missing.push("Python'da torch/opencv/librosa import edilemedi (WAV2LIP_PYTHON venv yolunu ver)");
  const value: Wav2LipInstall = { ok: missing.length === 0, missing, dir, python, checkpoint };
  installCache = { at: Date.now(), value };
  return value;
}

async function probeDims(file: string) {
  const { ffprobe } = await requireFfmpeg();
  const json = await run(ffprobe, [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height",
    "-show_entries",
    "format=duration",
    "-print_format",
    "json",
    file,
  ]);
  const data = JSON.parse(json || "{}") as { streams?: { width?: number; height?: number }[]; format?: { duration?: string } };
  return {
    width: Number(data.streams?.[0]?.width || 0),
    height: Number(data.streams?.[0]?.height || 0),
    duration: Number(data.format?.duration || 0),
  };
}

export async function anchorStatus(workspaceId: string, kaggleJobToken = ""): Promise<AnchorStatus> {
  const base = anchorBasePath(workspaceId);
  const baseExists = await exists(base);
  let dims = { width: 0, height: 0, duration: 0 };
  if (baseExists) dims = await probeDims(base).catch(() => dims);
  const facesCached = await exists(anchorFacesPath(workspaceId));
  const wav2lip = await wav2lipInstall();
  const state = prepareState.get(workspaceId) || { preparing: false, error: "", info: "" };
  const primaryExists = await exists(primaryImagePath(workspaceId));
  return {
    baseVideo: { exists: baseExists, path: baseExists ? anchorPublicUrl(workspaceId) : "", ...dims },
    facesCached,
    wav2lip,
    preparing: state.preparing,
    prepareError: state.error,
    prepareInfo: state.info,
    ready: baseExists && facesCached && wav2lip.ok && !state.preparing,
    primary: { exists: primaryExists, url: primaryExists ? primaryImageUrl(workspaceId) : "" },
    kaggle: await kaggleReadiness(workspaceId, kaggleJobToken),
  };
}

/** Kısa özet: neden hazır değil? */
export function anchorNotReadyReason(status: AnchorStatus) {
  if (status.preparing) return "Baz spiker videosu hâlâ hazırlanıyor.";
  if (!status.baseVideo.exists) return "Baz spiker videosu yüklenmemiş (Bülten → Yedek spiker).";
  if (!status.wav2lip.ok) return `Wav2Lip hazır değil: ${status.wav2lip.missing.join("; ")}`;
  if (!status.facesCached) return "Yüz önbelleği yok; Yedek spiker kartından Hazırla'ya bas.";
  return "";
}

function resizeFactor() {
  const value = Number(process.env.WAV2LIP_RESIZE_FACTOR || 1);
  return Number.isFinite(value) && value >= 1 ? Math.round(value) : 1;
}

function threads() {
  const value = Number(process.env.WAV2LIP_THREADS || 0);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function timeoutMs() {
  const minutes = Number(process.env.WAV2LIP_TIMEOUT_MIN || 35);
  return Math.max(5, Number.isFinite(minutes) ? minutes : 35) * 60 * 1000;
}

async function detectFaces(workspaceId: string, install: Wav2LipInstall) {
  const base = anchorBasePath(workspaceId);
  const args = [
    SCRIPT,
    "--wav2lip-dir",
    install.dir,
    "--face",
    base,
    "--faces-cache",
    anchorFacesPath(workspaceId),
    "--resize-factor",
    String(resizeFactor()),
    "--detect-only",
  ];
  await run(install.python, args, timeoutMs(), { cwd: install.dir });
}

/**
 * Yüklenen videoyu 25 fps, 720x1280 dikey, sessiz h264'e çevirir; Wav2Lip kuruluysa yüz önbelleğini üretir.
 * Uzun sürer; çağıran arka planda çalıştırmalı.
 */
export async function prepareAnchorBase(workspaceId: string, rawFile: string) {
  prepareState.set(workspaceId, { preparing: true, error: "", info: "Video normalize ediliyor…" });
  const base = anchorBasePath(workspaceId);
  const faces = anchorFacesPath(workspaceId);
  try {
    await mkdir(ANCHOR_DIR, { recursive: true });
    const info = await probe(rawFile);
    if (!Number.isFinite(info.duration) || info.duration < 5) {
      throw new Error("Baz spiker videosu en az 5 saniye olmalı");
    }
    const { ffmpeg } = await requireFfmpeg();
    await rm(faces, { force: true }).catch(() => undefined);
    await run(
      ffmpeg,
      [
        "-y",
        "-i",
        rawFile,
        "-t",
        String(BASE_MAX_SECONDS),
        "-an",
        "-vf",
        `scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,fps=${BASE_FPS},format=yuv420p`,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-movflags",
        "+faststart",
        base,
      ],
      300000,
    );
    const install = await wav2lipInstall(true);
    if (install.ok) {
      prepareState.set(workspaceId, { preparing: true, error: "", info: "Yüz tespiti çalışıyor (bir kez, birkaç dk)…" });
      await detectFaces(workspaceId, install);
      prepareState.set(workspaceId, { preparing: false, error: "", info: "Baz video ve yüz önbelleği hazır." });
    } else {
      prepareState.set(workspaceId, {
        preparing: false,
        error: "",
        info: `Baz video hazır; yüz önbelleği Wav2Lip kurulunca üretilecek (${install.missing[0] || "kurulum eksik"}).`,
      });
    }
  } catch (error) {
    prepareState.set(workspaceId, {
      preparing: false,
      error: error instanceof Error ? error.message : "Baz video hazırlanamadı",
      info: "",
    });
  } finally {
    await rm(rawFile, { force: true }).catch(() => undefined);
  }
}

/** Baz video var ama önbellek yoksa (ör. Wav2Lip sonradan kurulduysa) yalnızca yüz tespiti. */
export async function rebuildAnchorFaces(workspaceId: string) {
  const install = await wav2lipInstall(true);
  if (!install.ok) {
    prepareState.set(workspaceId, { preparing: false, error: `Wav2Lip hazır değil: ${install.missing.join("; ")}`, info: "" });
    return;
  }
  if (!(await exists(anchorBasePath(workspaceId)))) {
    prepareState.set(workspaceId, { preparing: false, error: "Baz spiker videosu yok", info: "" });
    return;
  }
  prepareState.set(workspaceId, { preparing: true, error: "", info: "Yüz tespiti çalışıyor…" });
  try {
    await detectFaces(workspaceId, install);
    prepareState.set(workspaceId, { preparing: false, error: "", info: "Yüz önbelleği hazır." });
  } catch (error) {
    prepareState.set(workspaceId, {
      preparing: false,
      error: error instanceof Error ? error.message : "Yüz tespiti başarısız",
      info: "",
    });
  }
}

export async function removeAnchorBase(workspaceId: string) {
  await rm(anchorBasePath(workspaceId), { force: true }).catch(() => undefined);
  await rm(anchorFacesPath(workspaceId), { force: true }).catch(() => undefined);
  prepareState.delete(workspaceId);
}

export async function saveAnchorUpload(workspaceId: string, buffer: Buffer) {
  await mkdir(ANCHOR_DIR, { recursive: true });
  const raw = path.join(ANCHOR_DIR, `${workspaceId}-secondary-raw-${Date.now()}.bin`);
  await writeFile(raw, buffer);
  return raw;
}

/**
 * Günün sesiyle dudak senkronlu spiker videosu üretir.
 * Çıktı public/uploads/bulten-{id}-spiker.mp4 (baz video çözünürlüğünde, ses gömülü).
 */
export async function renderWav2lipAnchor(input: {
  bulletinId: string;
  workspaceId: string;
  audioPath: string;
}): Promise<{ path: string; duration: number; elapsedSec: number }> {
  const install = await wav2lipInstall();
  if (!install.ok) throw new Error(`Wav2Lip hazır değil: ${install.missing.join("; ")}`);
  const base = anchorBasePath(input.workspaceId);
  if (!(await exists(base))) throw new Error("Baz spiker videosu yok");
  await mkdir(UPLOAD_DIR, { recursive: true });
  const tmp = await mkdtemp(path.join(os.tmpdir(), "bulten-w2l-"));
  const started = Date.now();
  try {
    const wav = path.join(tmp, "ses.wav");
    const { ffmpeg } = await requireFfmpeg();
    await run(ffmpeg, ["-y", "-i", absolutePublicFile(input.audioPath), "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], 120000);
    const filename = `bulten-${input.bulletinId}-spiker.mp4`;
    const output = path.join(UPLOAD_DIR, filename);
    await rm(output, { force: true }).catch(() => undefined);
    const args = [
      SCRIPT,
      "--wav2lip-dir",
      install.dir,
      "--face",
      base,
      "--audio",
      wav,
      "--outfile",
      output,
      "--checkpoint",
      install.checkpoint,
      "--faces-cache",
      anchorFacesPath(input.workspaceId),
      "--ffmpeg",
      ffmpeg,
      "--resize-factor",
      String(resizeFactor()),
      "--threads",
      String(threads()),
    ];
    await run(install.python, args, timeoutMs(), { cwd: install.dir });
    const info = await probe(output);
    if (!Number.isFinite(info.duration) || info.duration < 3) {
      await rm(output, { force: true }).catch(() => undefined);
      throw new Error("Wav2Lip çıktısı geçersiz");
    }
    return { path: `/uploads/${filename}`, duration: info.duration, elapsedSec: Math.round((Date.now() - started) / 1000) };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}