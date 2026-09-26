import { mkdir, rm, writeFile } from "fs/promises";
import path from "path";
import type { Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ROLE_LABELS, anchorImageInfo, publicOriginIsHttps, type AnchorImageInfo } from "@/lib/bulletin/anchor";
import { ANCHOR_ROLES, type AnchorRole } from "@/lib/bulletin/script";
import { probe } from "@/lib/video";

export type AnchorEngine = "kaggle" | "did";
export const ENGINE_LABELS: Record<AnchorEngine, string> = { kaggle: "Kaggle (SadTalker)", did: "D-ID" };

export type AnchorJobStatus = "pending" | "ready" | "failed" | "skipped";
export type AnchorVideoState = {
  status: AnchorJobStatus;
  path?: string;
  /** D-ID talk kimliği */
  jobId?: string;
  error?: string;
  claimedAt?: string;
  at?: string;
};
export type AnchorVideos = Partial<Record<AnchorRole, AnchorVideoState>>;

const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads");
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

export function engineOf(workspace: Pick<Workspace, "anchorEngine">): AnchorEngine {
  return workspace.anchorEngine === "did" ? "did" : "kaggle";
}

export function anchorNameOf(workspace: Pick<Workspace, "anchorPrimaryName" | "anchorSecondaryName">, role: AnchorRole) {
  return (role === "female" ? workspace.anchorPrimaryName : workspace.anchorSecondaryName).trim();
}

export function parseAnchorVideos(raw: string): AnchorVideos {
  try {
    const data = JSON.parse(raw || "{}") as AnchorVideos;
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

export function pendingRoles(videos: AnchorVideos) {
  return ANCHOR_ROLES.filter((role) => videos[role]?.status === "pending");
}

export function readyVideos(videos: AnchorVideos) {
  const result: Partial<Record<AnchorRole, string>> = {};
  for (const role of ANCHOR_ROLES) {
    const state = videos[role];
    if (state?.status === "ready" && state.path) result[role] = state.path;
  }
  return result;
}

/** Telegram/panel için kısa özet: "kadın ✓ · erkek ✗ (D-ID)" */
export function anchorsSummary(provider: string, videos: AnchorVideos) {
  if (provider !== "kaggle" && provider !== "did") return "yok (görüntü + dış ses)";
  const mark = (state?: AnchorVideoState) =>
    state?.status === "ready" ? "✓" : state?.status === "pending" ? "…" : state ? "✗" : "—";
  const parts = ANCHOR_ROLES.map((role) => `${role === "female" ? "kadın" : "erkek"} ${mark(videos[role])}`);
  return `${parts.join(" · ")} (${ENGINE_LABELS[provider]})`;
}

export type EngineReadiness = { engine: AnchorEngine; ok: boolean; missing: string[] };

export function engineReadiness(workspace: Workspace): EngineReadiness {
  const engine = engineOf(workspace);
  const missing: string[] = [];
  if (!publicOriginIsHttps()) missing.push("NEXT_PUBLIC_APP_URL genel HTTPS değil; spiker servisi panele ulaşamaz");
  if (engine === "kaggle" && !workspace.kaggleJobToken.trim()) {
    missing.push("Kaggle iş anahtarı üretilmemiş (Ayarlar → Akşam bülteni)");
  }
  if (engine === "did" && !workspace.didApiKey.trim()) missing.push("D-ID API anahtarı girilmemiş (Ayarlar → Akşam bülteni)");
  return { engine, ok: missing.length === 0, missing };
}

export type AnchorSetup = {
  mode: string;
  engine: AnchorEngine;
  readiness: EngineReadiness;
  roles: Record<AnchorRole, AnchorImageInfo & { label: string; name: string }>;
};

export async function anchorSetup(workspace: Workspace): Promise<AnchorSetup> {
  const [female, male] = await Promise.all(ANCHOR_ROLES.map((role) => anchorImageInfo(workspace.id, role)));
  const infos = { female, male };
  return {
    mode: workspace.bulletinAnchorMode === "none" ? "none" : "auto",
    engine: engineOf(workspace),
    readiness: engineReadiness(workspace),
    roles: {
      female: { ...infos.female, label: ROLE_LABELS.female, name: anchorNameOf(workspace, "female") },
      male: { ...infos.male, label: ROLE_LABELS.male, name: anchorNameOf(workspace, "male") },
    },
  };
}

const stateLocks = new Map<string, Promise<unknown>>();

/** Aynı bültenin iki rolü eşzamanlı güncellenebilir (iki yükleme); oku-değiştir-yaz sırayla yapılır. */
export async function updateAnchorVideo(bulletinId: string, role: AnchorRole, patch: Partial<AnchorVideoState>) {
  const previous = stateLocks.get(bulletinId) ?? Promise.resolve();
  const current = previous
    .catch(() => undefined)
    .then(async () => {
      const row = await prisma.bulletin.findUniqueOrThrow({ where: { id: bulletinId }, select: { anchorVideos: true } });
      const videos = parseAnchorVideos(row.anchorVideos);
      videos[role] = { ...(videos[role] || { status: "pending" }), ...patch, at: new Date().toISOString() };
      await prisma.bulletin.update({ where: { id: bulletinId }, data: { anchorVideos: JSON.stringify(videos) } });
      return videos;
    });
  stateLocks.set(bulletinId, current);
  try {
    return await current;
  } finally {
    if (stateLocks.get(bulletinId) === current) stateLocks.delete(bulletinId);
  }
}

/** Bekleyen rolleri "skipped" yapar (yedeğe geçiş). */
export async function skipPendingAnchors(bulletinId: string, reason: string) {
  const row = await prisma.bulletin.findUniqueOrThrow({ where: { id: bulletinId }, select: { anchorVideos: true } });
  const roles = pendingRoles(parseAnchorVideos(row.anchorVideos));
  for (const role of roles) await updateAnchorVideo(bulletinId, role, { status: "skipped", error: reason });
  return roles;
}

/** Spiker videosunu doğrulayıp public/uploads altına kaydeder. */
export async function saveAnchorVideo(bulletinId: string, role: AnchorRole, buffer: Buffer) {
  if (!buffer.length || buffer.length > MAX_VIDEO_BYTES) {
    return { ok: false as const, error: "Video boş veya 200 MB'tan büyük" };
  }
  await mkdir(UPLOAD_DIR, { recursive: true });
  const filename = `bulten-${bulletinId}-spiker-${role}.mp4`;
  const file = path.join(UPLOAD_DIR, filename);
  await writeFile(file, buffer);
  const info = await probe(file).catch(() => ({ duration: 0 }));
  if (!Number.isFinite(info.duration) || info.duration < 1) {
    await rm(file, { force: true }).catch(() => undefined);
    return { ok: false as const, error: "Video okunamadı veya çok kısa" };
  }
  return { ok: true as const, path: `/uploads/${filename}`, duration: info.duration };
}
