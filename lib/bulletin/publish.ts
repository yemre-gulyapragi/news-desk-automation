import { readFile } from "fs/promises";
import type { Bulletin, Workspace } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { BulletinScript } from "@/lib/bulletin/script";
import { parseScript } from "@/lib/bulletin/script";
import { parseSecrets } from "@/lib/platforms";
import {
  hostJpegOnFacebook,
  postFacebookVideo,
  postInstagramReel,
  postInstagramStory,
  publicOrigin,
  syncMetaAccounts,
} from "@/lib/social-publish";
import { absolutePublicFile } from "@/lib/video";

export const AI_ANCHOR_NOTE = "Bu bültende yapay zeka spiker kullanılmıştır.";

export function bulletinCaption(script: BulletinScript, brand: string, longDate: string) {
  const lines = script.items.map((item, index) => `${index + 1}. ${(item.headline || item.line1).replace(/\.$/, "")}`);
  return [`${brand} Akşam Bülteni · ${longDate}`, "", ...lines, "", AI_ANCHOR_NOTE].join("\n").slice(0, 2200);
}

export function bulletinCoverPath(bulletinId: string) {
  return `/uploads/bulten-${bulletinId}-kapak.jpg`;
}

export type BulletinPublishResult = {
  instagramPostId: string;
  instagramStoryId: string;
  facebookPostId: string;
  error: string;
};

export async function publishBulletin(
  bulletin: Bulletin,
  workspace: Workspace,
  caption: string,
): Promise<BulletinPublishResult> {
  if (!bulletin.finalVideoPath) {
    return {
      instagramPostId: bulletin.instagramPostId,
      instagramStoryId: bulletin.instagramStoryId,
      facebookPostId: bulletin.facebookPostId,
      error: "Bülten videosu yok",
    };
  }
  await syncMetaAccounts(workspace.id).catch(() => undefined);
  const accounts = await prisma.destinationAccount.findMany({
    where: { workspaceId: workspace.id, platform: { in: ["facebook", "instagram"] } },
  });
  const instagram = accounts.find((item) => item.platform === "instagram");
  const facebook = accounts.find((item) => item.platform === "facebook");
  const igSecrets = parseSecrets(instagram?.secrets || "{}");
  const fbSecrets = parseSecrets(facebook?.secrets || instagram?.secrets || "{}");

  const videoAsset = {
    id: "",
    path: bulletin.finalVideoPath,
    remoteUrl: `${publicOrigin()}/api/bulletins/${bulletin.id}/video.mp4`,
  };
  const errors: string[] = [];
  let instagramPostId = bulletin.instagramPostId || "";
  let instagramStoryId = bulletin.instagramStoryId || "";
  let facebookPostId = bulletin.facebookPostId || "";

  const cover = await readFile(absolutePublicFile(bulletinCoverPath(bulletin.id))).catch(() => null);

  if (!instagram || !igSecrets.igUserId || !igSecrets.pageAccessToken) {
    errors.push("Instagram hesabı bağlı değil");
  } else {
    const pageId = igSecrets.pageId || fbSecrets.pageId;
    const coverUrl =
      cover && pageId ? await hostJpegOnFacebook(pageId, igSecrets.pageAccessToken, cover).catch(() => "") : "";
    if (!instagramPostId) {
      const reel = await postInstagramReel(igSecrets.igUserId, igSecrets.pageAccessToken, videoAsset, caption, coverUrl).catch(
        (error) => ({ ok: false as const, error: error instanceof Error ? error.message : "Reels hata" }),
      );
      if (reel.ok) instagramPostId = reel.id;
      else errors.push(`Instagram Reels: ${reel.error}`);
    }
    if (!instagramStoryId) {
      const story = await postInstagramStory(igSecrets.igUserId, igSecrets.pageAccessToken, {
        videoAsset,
        preferVideo: true,
      }).catch((error) => ({ ok: false as const, error: error instanceof Error ? error.message : "Hikaye hata" }));
      if (story.ok) instagramStoryId = story.id;
      else errors.push(`Instagram hikaye: ${story.error}`);
    }
  }

  if (!facebook || !fbSecrets.pageId || !fbSecrets.pageAccessToken) {
    errors.push("Facebook hesabı bağlı değil");
  } else if (!facebookPostId) {
    const video = await postFacebookVideo(fbSecrets.pageId, fbSecrets.pageAccessToken, caption, videoAsset).catch((error) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : "Facebook video hata",
    }));
    if (video.ok) facebookPostId = video.id;
    else errors.push(`Facebook: ${video.error}`);
  }

  return { instagramPostId, instagramStoryId, facebookPostId, error: errors.join(" · ") };
}

export function bulletinScriptOf(bulletin: Bulletin): BulletinScript {
  return parseScript(bulletin.script) || { intro: "", introMale: "", items: [], outro: "", outroMale: "" };
}
