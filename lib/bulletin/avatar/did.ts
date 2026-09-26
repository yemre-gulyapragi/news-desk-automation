import type { Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import { anchorImageUrl } from "@/lib/bulletin/anchor";
import { parseAnchorVideos, pendingRoles, saveAnchorVideo, updateAnchorVideo } from "@/lib/bulletin/avatar";
import { anchorAudioUrl } from "@/lib/bulletin/avatar/kaggle";
import type { AnchorRole } from "@/lib/bulletin/script";

/** D-ID Talks API: fotoğraf + ses → konuşan video. https://docs.d-id.com/reference/createtalk */
const API = "https://api.d-id.com";

type DidError = { kind?: string; description?: string };
type DidTalk = { id?: string; status?: string; result_url?: string; error?: DidError | string } & DidError;

/** Studio'dan alınan anahtar "KULLANICI:ŞİFRE" biçimindedir ve Basic başlığına olduğu gibi yazılır. */
function headers(apiKey: string) {
  return { Authorization: `Basic ${apiKey.trim()}`, "Content-Type": "application/json", Accept: "application/json" };
}

function errorText(data: DidTalk, status: number) {
  const nested = typeof data.error === "string" ? data.error : data.error?.description || data.error?.kind;
  return nested || data.description || data.kind || `D-ID HTTP ${status}`;
}

export async function createTalk(apiKey: string, sourceUrl: string, audioUrl: string) {
  const response = await fetch(`${API}/talks`, {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({
      source_url: sourceUrl,
      script: { type: "audio", audio_url: audioUrl },
      // stitch: canlandırılan yüz orijinal görsele geri yerleştirilir (tüm kadraj korunur)
      config: { stitch: true, result_format: "mp4" },
    }),
  });
  const data = (await response.json().catch(() => ({}))) as DidTalk;
  if (!response.ok || !data.id) throw new Error(errorText(data, response.status));
  return data.id;
}

export async function getTalk(apiKey: string, id: string) {
  const response = await fetch(`${API}/talks/${encodeURIComponent(id)}`, { headers: headers(apiKey) });
  const data = (await response.json().catch(() => ({}))) as DidTalk;
  if (!response.ok) throw new Error(errorText(data, response.status));
  return { status: String(data.status || ""), resultUrl: String(data.result_url || ""), error: data.error ? errorText(data, 200) : "" };
}

/** Bekleyen ve henüz gönderilmemiş rolleri D-ID'ye gönderir. */
export async function submitDidJobs(bulletinId: string, workspace: Workspace) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id: bulletinId } });
  const videos = parseAnchorVideos(bulletin.anchorVideos);
  const messages: string[] = [];
  for (const role of pendingRoles(videos)) {
    if (videos[role]?.jobId) continue;
    try {
      const id = await createTalk(workspace.didApiKey, anchorImageUrl(workspace.id, role, true), anchorAudioUrl(bulletin.id, role));
      await updateAnchorVideo(bulletinId, role, { jobId: id, claimedAt: new Date().toISOString() });
      messages.push(`${roleText(role)} D-ID'ye gönderildi (${id}).`);
    } catch (error) {
      const text = error instanceof Error ? error.message : "D-ID isteği başarısız";
      await updateAnchorVideo(bulletinId, role, { status: "failed", error: text });
      messages.push(`${roleText(role)} D-ID hatası: ${text}`);
    }
  }
  return messages;
}

function roleText(role: AnchorRole) {
  return role === "female" ? "Kadın spiker" : "Erkek spiker";
}

/** Gönderilmiş rollerin durumunu sorgular; bitenleri indirip kaydeder. Günlük mesajları döner. */
export async function pollDidJobs(bulletinId: string, workspace: Workspace) {
  const bulletin = await prisma.bulletin.findUniqueOrThrow({ where: { id: bulletinId } });
  const videos = parseAnchorVideos(bulletin.anchorVideos);
  const messages: string[] = [];
  for (const role of pendingRoles(videos)) {
    const jobId = videos[role]?.jobId;
    if (!jobId) continue;
    try {
      const talk = await getTalk(workspace.didApiKey, jobId);
      if (talk.status === "done" && talk.resultUrl) {
        const response = await fetch(talk.resultUrl);
        if (!response.ok) throw new Error(`Sonuç indirilemedi (HTTP ${response.status})`);
        const saved = await saveAnchorVideo(bulletinId, role, Buffer.from(await response.arrayBuffer()));
        if (!saved.ok) throw new Error(saved.error);
        await updateAnchorVideo(bulletinId, role, { status: "ready", path: saved.path, error: "" });
        messages.push(`${roleText(role)} videosu D-ID'den geldi: ${saved.duration.toFixed(1)} sn.`);
      } else if (talk.status === "error" || talk.status === "rejected") {
        await updateAnchorVideo(bulletinId, role, { status: "failed", error: talk.error || talk.status });
        messages.push(`${roleText(role)} D-ID'de başarısız: ${talk.error || talk.status}`);
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : "D-ID sorgusu başarısız";
      messages.push(`${roleText(role)} D-ID sorgusu: ${text}`);
    }
  }
  return messages;
}
