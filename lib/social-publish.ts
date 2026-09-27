import { readFile } from "fs/promises";
import path from "path";
import type { Draft } from "@prisma/client";
import { prisma } from "@/lib/db";
import { composeFeedFrame, composeStoryFrame, saveFramedJpeg, usesNewFrameFormat } from "@/lib/frame";
import { cardTitle } from "@/lib/social-text";
import { ensureSourcePhoto, isSocialPhotoAsset } from "@/lib/images";
import { jpegFromAsset } from "@/lib/jpeg";
import { oauth1Header } from "@/lib/oauth1";
import { isMetaAuthError, metaAuthMessage, prepareMetaSecrets } from "@/lib/meta-token";
import { connectionStatus, parseSecrets } from "@/lib/platforms";
import { siteHost } from "@/lib/prompt";
import { composeFramedVideo, composeStillStoryVideo, isVideoAsset, readVideoFile, resolveLocalVideoPath, videoSourceUrl } from "@/lib/video";
import { normalizeXSecrets } from "@/lib/x-oauth";

function siteLink(siteUrl: string, slug: string) {
  if (!siteUrl.trim() || !slug.trim()) return "";
  return `${siteUrl.replace(/\/$/, "")}/haber/${slug}`;
}

function cleanSocialCaption(raw: string, fallback: string, host = "") {
  const hostPattern = host ? new RegExp(`\\b(?:www\\.)?${host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\s]*`, "gi") : null;
  return (
    raw
      .replace(/\n*Kaynak\s*:[\s\S]*$/i, "")
      .replace(/https?:\/\/[^\s)]+/gi, "")
      .replace(/\b(?:www\.)?example\.com[^\s]*/gi, "")
      .replace(hostPattern || /^$/, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim() || fallback
  );
}

function fullStoryCaption(draft: Draft, host = "") {
  const preferred = cleanSocialCaption(
    draft.captionInstagram || draft.captionFacebook || "",
    "",
    host,
  );
  if (preferred.length >= 400) return preferred;
  const body = cleanSocialCaption(draft.body || "", "", host);
  return cleanSocialCaption(`${draft.title.trim()}\n\n${body || draft.summary}`, draft.title, host);
}

function facebookMessage(draft: Draft, host = "") {
  const fromFacebook = cleanSocialCaption(draft.captionFacebook || "", "", host);
  if (fromFacebook.length >= 400) return fromFacebook;
  return fullStoryCaption(draft, host);
}

function instagramCaption(draft: Draft, host = "") {
  return fullStoryCaption(draft, host).slice(0, 2200);
}

function xText(draft: Draft, link: string) {
  const base = (draft.captionX || draft.title).trim();
  const withLink = link && !base.includes(link) ? `${base}\n${link}` : base;
  return withLink.slice(0, 280);
}

export function publicOrigin() {
  return (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/$/, "");
}

function mediaJpegUrl(assetId: string) {
  return `${publicOrigin()}/api/media/${assetId}.jpg`;
}

function mediaVideoUrl(assetId: string) {
  return `${publicOrigin()}/api/video/${assetId}.mp4`;
}

const SANLIURFA_PLACE_FALLBACK = "104022546299147";
let sanliurfaPlaceCache = "";

async function sanliurfaPlaceId(token: string) {
  if (sanliurfaPlaceCache) return sanliurfaPlaceCache;
  const search = await fetch(
    `https://graph.facebook.com/v21.0/pages/search?${new URLSearchParams({
      q: "Şanlıurfa",
      fields: "id,name,location,category_list",
      access_token: token,
    })}`,
  ).catch(() => null);
  const found = (await search?.json().catch(() => ({}))) as {
    data?: { id?: string; name?: string; location?: { city?: string; country?: string } }[];
  };
  const city = (found.data || []).find((item) => {
    const name = (item.name || "").toLocaleLowerCase("tr-TR");
    return Boolean(item.id) && Boolean(item.location) && /^(şanlıurfa|sanliurfa)(,|$)/i.test(name);
  });
  if (city?.id) {
    sanliurfaPlaceCache = city.id;
    return sanliurfaPlaceCache;
  }

  for (const id of [SANLIURFA_PLACE_FALLBACK, "108047619215174"]) {
    const info = await fetch(
      `https://graph.facebook.com/v21.0/${id}?${new URLSearchParams({
        fields: "id,name,location",
        access_token: token,
      })}`,
    ).catch(() => null);
    const page = (await info?.json().catch(() => ({}))) as { id?: string; name?: string; error?: unknown };
    if (page.id && !page.error && /şanl[ıi]urfa|sanliurfa/i.test(page.name || "şanlıurfa")) {
      sanliurfaPlaceCache = page.id;
      return sanliurfaPlaceCache;
    }
  }
  return SANLIURFA_PLACE_FALLBACK;
}

function applyFacebookPlace(body: URLSearchParams | FormData, placeId: string) {
  if (!placeId) return;
  if (body instanceof URLSearchParams) {
    body.set("place", placeId);
    body.set("is_explicit_place", "true");
    return;
  }
  body.append("place", placeId);
  body.append("is_explicit_place", "true");
}

async function waitInstagramContainer(
  creationId: string,
  token: string,
  opts?: { requireFinished?: boolean; tries?: number; delayMs?: number },
) {
  const tries = opts?.tries ?? 8;
  const delayMs = opts?.delayMs ?? 1500;
  for (let i = 0; i < tries; i += 1) {
    const response = await fetch(
      `https://graph.facebook.com/v21.0/${creationId}?${new URLSearchParams({
        fields: "status_code,status",
        access_token: token,
      })}`,
    );
    const data = (await response.json().catch(() => ({}))) as {
      status_code?: string;
      status?: string;
      error?: { message?: string };
    };
    if (data.status_code === "FINISHED") return { ok: true as const };
    if (data.status_code === "ERROR" || data.error) {
      return { ok: false as const, error: data.error?.message || data.status || "Instagram görsel hazırlanamadı" };
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  if (opts?.requireFinished) {
    return { ok: false as const, error: "Instagram video hâlâ işleniyor" };
  }
  return { ok: true as const };
}

async function facebookPhotoPost(photoOrPostId: string, token: string) {
  if (!photoOrPostId) return { url: "", isPhoto: false, message: "", hasPlace: false };
  const response = await fetch(
    `https://graph.facebook.com/v21.0/${photoOrPostId}?${new URLSearchParams({
      fields: "type,message,place,full_picture,images,attachments{media_type,type,media}",
      access_token: token,
    })}`,
  );
  const data = (await response.json().catch(() => ({}))) as {
    type?: string;
    message?: string;
    place?: { id?: string } | string;
    full_picture?: string;
    images?: { source?: string }[];
    attachments?: { data?: { media_type?: string; type?: string; media?: { image?: { src?: string } } }[] };
  };
  const url = data.images?.[0]?.source || data.full_picture || data.attachments?.data?.[0]?.media?.image?.src || "";
  const isPhoto =
    data.type === "photo" ||
    data.attachments?.data?.[0]?.media_type === "photo" ||
    data.attachments?.data?.[0]?.type === "photo" ||
    Boolean(data.images?.[0]?.source);
  return {
    url,
    isPhoto,
    message: data.message || "",
    hasPlace: Boolean(typeof data.place === "string" ? data.place : data.place?.id),
  };
}

async function facebookPhotoUrl(photoOrPostId: string, token: string) {
  const info = await facebookPhotoPost(photoOrPostId, token);
  return info.url;
}

export async function hostJpegOnFacebook(pageId: string, token: string, jpeg: Buffer) {
  const form = new FormData();
  form.append("source", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "cover.jpg");
  form.append("published", "false");
  form.append("access_token", token);
  const uploaded = await fetch(`https://graph.facebook.com/v21.0/${pageId}/photos`, {
    method: "POST",
    body: form,
  });
  const data = (await uploaded.json().catch(() => ({}))) as { id?: string };
  if (!data.id) return "";
  return facebookPhotoUrl(data.id, token);
}

async function postInstagram(igUserId: string, token: string, imageUrls: string[], caption: string) {
  const candidates = [...new Set(imageUrls.filter((url) => /^https:\/\//i.test(url) && !/localhost|127\.0\.0\.1/i.test(url)))];
  if (!candidates.length) {
    return { ok: false as const, error: "Instagram için genel HTTPS JPEG yok." };
  }

  const placeId = await sanliurfaPlaceId(token).catch(() => SANLIURFA_PLACE_FALLBACK);
  let lastError = "Instagram görsel kabul etmedi";
  for (const imageUrl of candidates) {
    const bodies = [
      new URLSearchParams({
        image_url: imageUrl,
        caption,
        location_id: placeId,
        access_token: token,
      }),
      new URLSearchParams({
        image_url: imageUrl,
        caption,
        access_token: token,
      }),
    ];
    for (const body of bodies) {
      const create = await fetch(`https://graph.facebook.com/v21.0/${igUserId}/media`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      const created = (await create.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
      if (!created.id) {
        lastError = created.error?.message || `Instagram container ${create.status}`;
        continue;
      }

      const ready = await waitInstagramContainer(created.id, token);
      if (!ready.ok) {
        lastError = ready.error;
        continue;
      }

      const publish = await fetch(`https://graph.facebook.com/v21.0/${igUserId}/media_publish`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ creation_id: created.id, access_token: token }),
      });
      const published = (await publish.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
      if (published.id) return { ok: true as const, id: published.id };
      lastError = published.error?.message || `Instagram yayın ${publish.status}`;
    }
  }

  return { ok: false as const, error: lastError };
}

async function publishInstagramContainer(igUserId: string, token: string, creationId: string) {
  const publish = await fetch(`https://graph.facebook.com/v21.0/${igUserId}/media_publish`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ creation_id: creationId, access_token: token }),
  });
  const published = (await publish.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
  if (published.id) return { ok: true as const, id: published.id };
  return { ok: false as const, error: published.error?.message || `Instagram yayın ${publish.status}` };
}

async function createReelContainer(igUserId: string, token: string, fields: Record<string, string | undefined>) {
  const body = new URLSearchParams({
    media_type: "REELS",
    share_to_feed: "true",
    access_token: token,
  });
  for (const [key, value] of Object.entries(fields)) {
    if (value) body.set(key, value);
  }
  const create = await fetch(`https://graph.facebook.com/v21.0/${igUserId}/media`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  return (await create.json().catch(() => ({}))) as {
    id?: string;
    uri?: string;
    error?: { message?: string };
  };
}

function reelVideoUrls(videoAsset: { id: string; path: string; remoteUrl?: string | null }) {
  const remote = videoSourceUrl(videoAsset);
  const hosted = videoAsset.id && !/^https?:\/\//i.test(videoAsset.path) ? mediaVideoUrl(videoAsset.id) : "";
  return [...new Set([remote, hosted].filter((url) => /^https:\/\//i.test(url) && !/localhost|127\.0\.0\.1/i.test(url)))];
}

export async function postInstagramReel(
  igUserId: string,
  token: string,
  videoAsset: { id: string; path: string; remoteUrl?: string | null },
  caption: string,
  coverUrl = "",
) {
  const placeId = await sanliurfaPlaceId(token).catch(() => SANLIURFA_PLACE_FALLBACK);
  const videoUrls = reelVideoUrls(videoAsset);
  const file =
    (await readVideoFile(videoAsset.path).catch(() => null)) ||
    (videoAsset.remoteUrl ? await readVideoFile(videoAsset.remoteUrl).catch(() => null) : null);
  let lastError = "Instagram Reels kabul etmedi";

  if (file?.length) {
    const resumableFields = [
      { caption, location_id: placeId, cover_url: coverUrl, upload_type: "resumable" },
      { caption, location_id: placeId, upload_type: "resumable" },
      { caption, upload_type: "resumable" },
    ].filter((item) => !("cover_url" in item) || Boolean(coverUrl && /^https:\/\//i.test(coverUrl)));

    for (const fields of resumableFields) {
      const created = await createReelContainer(igUserId, token, fields);
      if (!created.id) {
        lastError = created.error?.message || "Instagram Reels container açılamadı";
        continue;
      }
      const uploadUrl = created.uri || `https://rupload.facebook.com/ig-api-upload/v21.0/${created.id}`;
      const uploaded = await fetch(uploadUrl, {
        method: "POST",
        headers: {
          Authorization: `OAuth ${token}`,
          offset: "0",
          file_size: String(file.length),
        },
        body: new Uint8Array(file),
      });
      const uploadData = (await uploaded.json().catch(() => ({}))) as {
        success?: boolean;
        debug_info?: { message?: string };
        error?: { message?: string };
      };
      if (!uploaded.ok && !uploadData.success) {
        lastError = uploadData.error?.message || uploadData.debug_info?.message || `Reels yükleme ${uploaded.status}`;
        continue;
      }
      const ready = await waitInstagramContainer(created.id, token, {
        requireFinished: true,
        tries: 40,
        delayMs: 3000,
      });
      if (!ready.ok) {
        lastError = ready.error;
        continue;
      }
      const published = await publishInstagramContainer(igUserId, token, created.id);
      if (published.ok) return published;
      lastError = published.error;
    }
  }

  if (!videoUrls.length) {
    lastError = lastError === "Instagram Reels kabul etmedi" ? "Reels için genel HTTPS video adresi yok" : lastError;
  }

  for (const videoUrl of videoUrls) {
    const urlFields = [
      { caption, location_id: placeId, cover_url: coverUrl, video_url: videoUrl },
      { caption, location_id: placeId, video_url: videoUrl },
      { caption, video_url: videoUrl },
    ].filter((item) => !("cover_url" in item) || Boolean(coverUrl && /^https:\/\//i.test(coverUrl)));

    for (const fields of urlFields) {
      const created = await createReelContainer(igUserId, token, fields);
      if (!created.id) {
        lastError = created.error?.message || "Instagram Reels URL container açılamadı";
        continue;
      }
      const ready = await waitInstagramContainer(created.id, token, {
        requireFinished: true,
        tries: 40,
        delayMs: 3000,
      });
      if (!ready.ok) {
        lastError = ready.error;
        continue;
      }
      const published = await publishInstagramContainer(igUserId, token, created.id);
      if (published.ok) return published;
      lastError = published.error;
    }
  }

  return { ok: false as const, error: lastError };
}

async function createStoryContainer(igUserId: string, token: string, fields: Record<string, string | undefined>) {
  const body = new URLSearchParams({
    media_type: "STORIES",
    access_token: token,
  });
  for (const [key, value] of Object.entries(fields)) {
    if (value) body.set(key, value);
  }
  const create = await fetch(`https://graph.facebook.com/v21.0/${igUserId}/media`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  return (await create.json().catch(() => ({}))) as {
    id?: string;
    uri?: string;
    error?: { message?: string };
  };
}

export async function postInstagramStory(
  igUserId: string,
  token: string,
  input: {
    imageUrls?: string[];
    videoAsset?: { id: string; path: string; remoteUrl?: string | null } | null;
    preferVideo?: boolean;
  },
) {
  let lastError = "Instagram hikaye kabul etmedi";
  const imageUrls = [...new Set((input.imageUrls || []).filter((url) => /^https:\/\//i.test(url) && !/localhost|127\.0\.0\.1/i.test(url)))];

  const publishImage = async (imageUrl: string) => {
    const created = await createStoryContainer(igUserId, token, { image_url: imageUrl });
    if (!created.id) {
      lastError = created.error?.message || "Instagram hikaye görseli kabul etmedi";
      return null;
    }
    const ready = await waitInstagramContainer(created.id, token);
    if (!ready.ok) {
      lastError = ready.error;
      return null;
    }
    const published = await publishInstagramContainer(igUserId, token, created.id);
    if (published.ok) return published;
    lastError = published.error;
    return null;
  };

  if (!input.preferVideo) {
    for (const imageUrl of imageUrls) {
      const published = await publishImage(imageUrl);
      if (published) return published;
    }
  }

  const videoAsset = input.videoAsset;
  if (videoAsset) {
    const file =
      (await readVideoFile(videoAsset.path).catch(() => null)) ||
      (videoAsset.remoteUrl ? await readVideoFile(videoAsset.remoteUrl).catch(() => null) : null);
    if (file?.length) {
      const created = await createStoryContainer(igUserId, token, { upload_type: "resumable" });
      if (created.id) {
        const uploadUrl = created.uri || `https://rupload.facebook.com/ig-api-upload/v21.0/${created.id}`;
        const uploaded = await fetch(uploadUrl, {
          method: "POST",
          headers: {
            Authorization: `OAuth ${token}`,
            offset: "0",
            file_size: String(file.length),
          },
          body: new Uint8Array(file),
        });
        const uploadData = (await uploaded.json().catch(() => ({}))) as {
          success?: boolean;
          error?: { message?: string };
          debug_info?: { message?: string };
        };
        if (uploaded.ok || uploadData.success) {
          const ready = await waitInstagramContainer(created.id, token, {
            requireFinished: true,
            tries: 40,
            delayMs: 3000,
          });
          if (ready.ok) {
            const published = await publishInstagramContainer(igUserId, token, created.id);
            if (published.ok) return published;
            lastError = published.error;
          } else lastError = ready.error;
        } else {
          lastError = uploadData.error?.message || uploadData.debug_info?.message || `Hikaye yükleme ${uploaded.status}`;
        }
      } else lastError = created.error?.message || "Instagram hikaye container açılamadı";
    }

    for (const videoUrl of reelVideoUrls(videoAsset)) {
      const created = await createStoryContainer(igUserId, token, { video_url: videoUrl });
      if (!created.id) {
        lastError = created.error?.message || "Instagram hikaye video URL kabul etmedi";
        continue;
      }
      const ready = await waitInstagramContainer(created.id, token, {
        requireFinished: true,
        tries: 40,
        delayMs: 3000,
      });
      if (!ready.ok) {
        lastError = ready.error;
        continue;
      }
      const published = await publishInstagramContainer(igUserId, token, created.id);
      if (published.ok) return published;
      lastError = published.error;
    }
  }

  if (input.preferVideo) {
    for (const imageUrl of imageUrls) {
      const published = await publishImage(imageUrl);
      if (published) return published;
    }
  }

  return { ok: false as const, error: lastError };
}

export async function postFacebookVideo(
  pageId: string,
  token: string,
  message: string,
  videoAsset: { id?: string; path: string; remoteUrl?: string | null },
) {
  const placeId = await sanliurfaPlaceId(token).catch(() => SANLIURFA_PLACE_FALLBACK);
  const file =
    (await readVideoFile(videoAsset.path).catch(() => null)) ||
    (videoAsset.remoteUrl ? await readVideoFile(videoAsset.remoteUrl).catch(() => null) : null);
  const attempts: Array<{ place: boolean }> = [{ place: true }, { place: false }];
  let lastError = "Facebook video kabul etmedi";
  if (file?.length) {
    for (const attempt of attempts) {
      const form = new FormData();
      form.append("source", new Blob([new Uint8Array(file)], { type: "video/mp4" }), "reel.mp4");
      form.append("description", message);
      form.append("published", "true");
      if (attempt.place) applyFacebookPlace(form, placeId);
      form.append("access_token", token);
      const posted = await fetch(`https://graph.facebook.com/v21.0/${pageId}/videos`, {
        method: "POST",
        body: form,
      });
      const data = (await posted.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
      if (posted.ok && data.id) return { ok: true as const, id: data.id };
      lastError = facebookError(data.error?.message || `Facebook video ${posted.status}`);
    }
  }

  const publicUrls = [
    videoSourceUrl(videoAsset),
    videoAsset.id && !/^https?:\/\//i.test(videoAsset.path) ? mediaVideoUrl(videoAsset.id) : "",
    !/^https?:\/\//i.test(videoAsset.path)
      ? `${publicOrigin()}${videoAsset.path.startsWith("/") ? videoAsset.path : `/${videoAsset.path}`}`
      : "",
  ].filter((url) => /^https:\/\//i.test(url) && !/localhost|127\.0\.0\.1/i.test(url));

  for (const publicUrl of [...new Set(publicUrls)]) {
    const body = new URLSearchParams({ file_url: publicUrl, description: message, access_token: token });
    applyFacebookPlace(body, placeId);
    const posted = await fetch(`https://graph.facebook.com/v21.0/${pageId}/videos`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    const data = (await posted.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
    if (posted.ok && data.id) return { ok: true as const, id: data.id };
    lastError = facebookError(data.error?.message || `Facebook video URL ${posted.status}`);
  }
  return { ok: false as const, error: lastError };
}

async function facebookMediaPost(photoOrPostId: string, token: string) {
  const info = await facebookPhotoPost(photoOrPostId, token);
  const response = await fetch(
    `https://graph.facebook.com/v21.0/${photoOrPostId}?${new URLSearchParams({
      fields: "type,status_type,source,length,permalink_url",
      access_token: token,
    })}`,
  );
  const data = (await response.json().catch(() => ({}))) as {
    type?: string;
    status_type?: string;
    source?: string;
    length?: number;
  };
  const isVideo =
    data.type === "video" ||
    data.status_type === "added_video" ||
    Boolean(data.source) ||
    Number(data.length || 0) > 0;
  return { ...info, isVideo };
}

function facebookError(message: string) {
  if (isMetaAuthError(message)) return metaAuthMessage(message);
  if (/#200|pages_manage_posts|pages_read_engagement|publish_to_groups|group/i.test(message)) {
    return "Facebook Page token yetkisiz veya User token. Graph Explorer’da sayfayı seçip Page token al: pages_show_list, pages_read_engagement, pages_manage_posts.";
  }
  return message;
}

async function postFacebook(
  pageId: string,
  token: string,
  message: string,
  jpeg?: Buffer | null,
  imageUrl = "",
) {
  const placeId = await sanliurfaPlaceId(token).catch(() => SANLIURFA_PLACE_FALLBACK);
  if (jpeg?.length) {
    const form = new FormData();
    form.append("source", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "cover.jpg");
    form.append("caption", message);
    applyFacebookPlace(form, placeId);
    form.append("access_token", token);
    const photo = await fetch(`https://graph.facebook.com/v21.0/${pageId}/photos`, {
      method: "POST",
      body: form,
    });
    const photoData = (await photo.json().catch(() => ({}))) as {
      id?: string;
      post_id?: string;
      error?: { message?: string };
    };
    if (photo.ok && (photoData.post_id || photoData.id)) {
      return { ok: true as const, id: photoData.post_id || photoData.id || "" };
    }
    const retryForm = new FormData();
    retryForm.append("source", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "cover.jpg");
    retryForm.append("caption", message);
    retryForm.append("access_token", token);
    const retried = await fetch(`https://graph.facebook.com/v21.0/${pageId}/photos`, {
      method: "POST",
      body: retryForm,
    });
    const retryData = (await retried.json().catch(() => ({}))) as { id?: string; post_id?: string };
    if (retried.ok && (retryData.post_id || retryData.id)) {
      return { ok: true as const, id: retryData.post_id || retryData.id || "" };
    }
    if (imageUrl && /^https:\/\//i.test(imageUrl) && !/localhost|127\.0\.0\.1/i.test(imageUrl)) {
      const byUrl = new URLSearchParams({ url: imageUrl, caption: message, access_token: token });
      applyFacebookPlace(byUrl, placeId);
      const urlPost = await fetch(`https://graph.facebook.com/v21.0/${pageId}/photos`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: byUrl,
      });
      const urlData = (await urlPost.json().catch(() => ({}))) as { id?: string; post_id?: string; error?: { message?: string } };
      if (urlPost.ok && (urlData.post_id || urlData.id)) {
        return { ok: true as const, id: urlData.post_id || urlData.id || "" };
      }
    }
    return {
      ok: false as const,
      error: facebookError(photoData.error?.message || `Facebook fotoğraf ${photo.status}`),
    };
  }

  if (imageUrl && /^https:\/\//i.test(imageUrl) && !/\.svg(\?|$)/i.test(imageUrl) && !/localhost|127\.0\.0\.1/i.test(imageUrl)) {
    const photoBody = new URLSearchParams({ url: imageUrl, caption: message, access_token: token });
    applyFacebookPlace(photoBody, placeId);
    const photo = await fetch(`https://graph.facebook.com/v21.0/${pageId}/photos`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: photoBody,
    });
    const photoData = (await photo.json().catch(() => ({}))) as { id?: string; post_id?: string; error?: { message?: string } };
    if (photo.ok && (photoData.post_id || photoData.id)) {
      return { ok: true as const, id: photoData.post_id || photoData.id || "" };
    }
    return { ok: false as const, error: facebookError(photoData.error?.message || `Facebook fotoğraf ${photo.status}`) };
  }

  const body = new URLSearchParams({ message, access_token: token });
  applyFacebookPlace(body, placeId);
  const response = await fetch(`https://graph.facebook.com/v21.0/${pageId}/feed`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await response.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
  if (!response.ok || !data.id) {
    return { ok: false as const, error: facebookError(data.error?.message || `Facebook ${response.status}`) };
  }
  return { ok: true as const, id: data.id };
}

async function loadImageBuffer(assetPath: string): Promise<{ buffer: Buffer; mime: string; name: string } | null> {
  try {
    if (/^https?:\/\//i.test(assetPath)) {
      const response = await fetch(assetPath);
      if (!response.ok) return null;
      const mime = response.headers.get("content-type") || "image/jpeg";
      if (!mime.startsWith("image/") || mime.includes("svg")) return null;
      const ext = mime.includes("png") ? "png" : mime.includes("webp") ? "webp" : "jpg";
      return { buffer: Buffer.from(await response.arrayBuffer()), mime, name: `cover.${ext}` };
    }
    const file = path.join(process.cwd(), "public", assetPath.replace(/^\//, ""));
    const buffer = await readFile(file);
    const ext = path.extname(file).toLowerCase();
    if (ext === ".svg") return null;
    const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    return { buffer, mime, name: path.basename(file) };
  } catch {
    return null;
  }
}

async function uploadXMedia(secrets: Record<string, string>, assetPath: string): Promise<string | null> {
  const image = await loadImageBuffer(assetPath);
  if (!image) return null;
  const url = "https://upload.twitter.com/1.1/media/upload.json";
  const form = new FormData();
  form.append("media", new Blob([new Uint8Array(image.buffer)], { type: image.mime }), image.name);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: oauth1Header({
        method: "POST",
        url,
        consumerKey: secrets.apiKey,
        consumerSecret: secrets.apiSecret,
        token: secrets.accessToken,
        tokenSecret: secrets.accessSecret,
      }),
    },
    body: form,
  });
  const data = (await response.json().catch(() => ({}))) as { media_id_string?: string };
  return data.media_id_string || null;
}

async function postX(secrets: Record<string, string>, text: string, mediaId?: string | null) {
  const url = "https://api.twitter.com/2/tweets";
  const payload: { text: string; media?: { media_ids: string[] } } = { text };
  if (mediaId) payload.media = { media_ids: [mediaId] };
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: oauth1Header({
        method: "POST",
        url,
        consumerKey: secrets.apiKey,
        consumerSecret: secrets.apiSecret,
        token: secrets.accessToken,
        tokenSecret: secrets.accessSecret,
      }),
    },
    body: JSON.stringify(payload),
  });
  const data = (await response.json().catch(() => ({}))) as {
    data?: { id?: string };
    detail?: string;
    title?: string;
    errors?: { message?: string }[];
  };
  const id = data.data?.id;
  if (!response.ok || !id) {
    return {
      ok: false as const,
      error: data.detail || data.errors?.[0]?.message || data.title || `X ${response.status}`,
    };
  }
  return { ok: true as const, id };
}

export async function syncMetaAccounts(workspaceId: string) {
  const accounts = await prisma.destinationAccount.findMany({
    where: { workspaceId, platform: { in: ["facebook", "instagram"] } },
  });
  for (const account of accounts) {
    const secrets = parseSecrets(account.secrets);
    const prepared = await prepareMetaSecrets(secrets).catch((error) => ({
      secrets,
      note: "",
      error: error instanceof Error ? error.message : "Meta doğrulanamadı",
    }));
    const status = prepared.error
      ? "disconnected"
      : connectionStatus(account.platform, prepared.secrets, account.handle);
    await prisma.destinationAccount.update({
      where: { id: account.id },
      data: {
        secrets: JSON.stringify(prepared.secrets),
        status,
      },
    });
  }
}

async function upsertFramedAsset(draftId: string, reason: string, relPath: string, kind = "upload") {
  const existing = await prisma.draftAsset.findFirst({ where: { draftId, reason } });
  if (existing) {
    return prisma.draftAsset.update({ where: { id: existing.id }, data: { path: relPath, kind } });
  }
  return prisma.draftAsset.create({
    data: { draftId, path: relPath, kind, reason, remoteUrl: "" },
  });
}

export async function ensureFramedDraftMedia(
  draft: { id: string; title: string; eventType?: string; hook?: string; sourceUrl?: string | null; createdAt?: Date | string },
  opts?: { stillVideo?: boolean },
) {
  await ensureSourcePhoto(draft.id);
  const assets = await prisma.draftAsset.findMany({
    where: { draftId: draft.id },
    orderBy: { createdAt: "desc" },
  });
  const sourcePhoto = assets.find(isSocialPhotoAsset);
  const sourceJpeg = sourcePhoto ? await jpegFromAsset(sourcePhoto, draft.sourceUrl || "", { preserve: true }) : null;
  const feedAssetExisting = assets.find((item) => item.reason === "Ornek çerçeve") || null;
  const storyAssetExisting = assets.find((item) => item.reason === "Ornek hikaye") || null;
  const storyVideoExisting = assets.find((item) => item.reason === "Ornek hikaye video") || null;
  if (!sourceJpeg) {
    return { sourceJpeg: null, feedJpeg: null, storyJpeg: null, feedAsset: feedAssetExisting, storyAsset: storyAssetExisting, storyVideo: storyVideoExisting };
  }

  let createdAt = draft.createdAt;
  if (!createdAt) {
    const row = await prisma.draft.findUnique({ where: { id: draft.id }, select: { createdAt: true } });
    createdAt = row?.createdAt;
  }
  if (!usesNewFrameFormat(createdAt)) {
    return {
      sourceJpeg,
      feedJpeg: feedAssetExisting ? await jpegFromAsset(feedAssetExisting, draft.sourceUrl || "", { preserve: true }) : null,
      storyJpeg: storyAssetExisting ? await jpegFromAsset(storyAssetExisting, draft.sourceUrl || "", { preserve: true }) : null,
      feedAsset: feedAssetExisting,
      storyAsset: storyAssetExisting,
      storyVideo: storyVideoExisting,
    };
  }

  // Kart üstünde uzun başlık yerine kısa vurucu yazı (SON DAKİKA | ...); fotoğraf öne çıkar.
  const cardText = cardTitle(draft.eventType || "diger", draft.hook || "", draft.title);
  const [feedBuffer, storyBuffer] = await Promise.all([
    composeFeedFrame(sourceJpeg, cardText),
    composeStoryFrame(sourceJpeg, cardText),
  ]);
  const [feedPath, storyPath] = await Promise.all([
    saveFramedJpeg(`${draft.id}-cerceve-feed.jpg`, feedBuffer),
    saveFramedJpeg(`${draft.id}-cerceve-story.jpg`, storyBuffer),
  ]);
  const [feedAsset, storyAsset] = await Promise.all([
    upsertFramedAsset(draft.id, "Ornek çerçeve", feedPath),
    upsertFramedAsset(draft.id, "Ornek hikaye", storyPath),
  ]);

  let storyVideo: { id: string; path: string; remoteUrl?: string | null } | null = null;
  if (opts?.stillVideo !== false) {
    try {
      const videoPath = await composeStillStoryVideo(storyBuffer, `${draft.id}-cerceve-story.mp4`);
      storyVideo = await upsertFramedAsset(draft.id, "Ornek hikaye video", videoPath, "video");
    } catch {
      storyVideo = null;
    }
  }

  return {
    sourceJpeg,
    feedJpeg: feedBuffer,
    storyJpeg: storyBuffer,
    feedAsset,
    storyAsset,
    storyVideo,
  };
}

export async function publishDraftToSocial(
  draft: Draft,
  channels: string[],
  opts?: { storyOnly?: boolean },
) {
  await syncMetaAccounts(draft.workspaceId);
  const [workspace, accounts] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: draft.workspaceId } }),
    prisma.destinationAccount.findMany({
      where: { workspaceId: draft.workspaceId, platform: { in: ["facebook", "instagram", "x"] } },
    }),
  ]);
  const host = siteHost(workspace?.siteUrl || "");
  const link = siteLink(workspace?.siteUrl || "", draft.siteSlug);
  const errors: string[] = [];
  let facebookPostId = draft.facebookPostId || "";
  let instagramPostId = draft.instagramPostId || "";
  let instagramStoryId = draft.instagramStoryId || "";
  let xPostId = draft.xPostId || "";
  const framed = await ensureFramedDraftMedia(draft);
  const assets = await prisma.draftAsset.findMany({
    where: { draftId: draft.id },
    orderBy: { createdAt: "desc" },
  });
  const sourcePhoto = assets.find(isSocialPhotoAsset);
  let videoAsset =
    assets.find((item) => item.reason === "Ornek video") ||
    assets.find((item) => isVideoAsset(item) && !/Ornek hikaye/i.test(item.reason));
  const jpeg = framed.feedJpeg || framed.sourceJpeg;
  const storyJpeg = framed.storyJpeg;
  const sourceJpegUrl = framed.feedAsset ? mediaJpegUrl(framed.feedAsset.id) : sourcePhoto && framed.sourceJpeg ? mediaJpegUrl(sourcePhoto.id) : "";
  const storyJpegUrl = framed.storyAsset ? mediaJpegUrl(framed.storyAsset.id) : "";
  const framedFeedPath = framed.feedAsset?.path || sourcePhoto?.path || "";
  const storyStillVideo = framed.storyVideo;

  if (videoAsset && videoAsset.reason !== "Ornek video" && usesNewFrameFormat(draft.createdAt)) {
    const localVideo = await resolveLocalVideoPath(videoAsset).catch(() => "");
    if (localVideo) {
      try {
        const framedPath = await composeFramedVideo(
          localVideo,
          `${draft.id}-cerceve-reel.mp4`,
          "story",
          cardTitle(draft.eventType, draft.hook, draft.title),
        );
        const framed = await upsertFramedAsset(draft.id, "Ornek video", framedPath);
        videoAsset = { ...videoAsset, id: framed.id, path: framedPath, remoteUrl: videoAsset.remoteUrl || "" };
      } catch {
        // ham video ile devam
      }
    }
  }

  const missingPhotoHint = draft.sourceUrl
    ? `kaynak foto indirilemedi (${draft.sourceUrl})`
    : "kaynak haberde foto yok";

  if (opts?.storyOnly) {
    const account = accounts.find((item) => item.platform === "instagram");
    const secrets = parseSecrets(account?.secrets || "{}");
    const facebookAccount = accounts.find((item) => item.platform === "facebook");
    const facebookSecrets = parseSecrets(facebookAccount?.secrets || account?.secrets || "{}");
    if (!account || !secrets.igUserId || !secrets.pageAccessToken) {
      errors.push("Instagram hesabı bağlı değil");
    } else if (!instagramStoryId) {
      const pageId = secrets.pageId || facebookSecrets.pageId;
      const hostedStory =
        storyJpeg && pageId
          ? await hostJpegOnFacebook(pageId, secrets.pageAccessToken, storyJpeg).catch(() => "")
          : "";
      const story = await postInstagramStory(secrets.igUserId, secrets.pageAccessToken, {
        imageUrls: [storyJpegUrl, hostedStory],
        videoAsset: storyStillVideo,
        preferVideo: Boolean(storyStillVideo),
      });
      if (story.ok) instagramStoryId = story.id;
      else errors.push(`Instagram hikaye: ${story.error}`);
    }
    return { facebookPostId, instagramPostId, instagramStoryId, xPostId, error: errors.join(" · ") };
  }

  if (channels.includes("facebook")) {
    const account = accounts.find((item) => item.platform === "facebook");
    const secrets = parseSecrets(account?.secrets || "{}");
    if (!account || !secrets.pageId || !secrets.pageAccessToken) {
      errors.push("Facebook hesabı bağlı değil");
    } else {
      if (facebookPostId) {
        const posted = await facebookMediaPost(facebookPostId, secrets.pageAccessToken).catch(() => ({
          url: "",
          isPhoto: false,
          isVideo: false,
          message: "",
          hasPlace: false,
        }));
        const hasSiteLink =
          /https?:\/\//i.test(posted.message) ||
          (host ? posted.message.toLocaleLowerCase("tr-TR").includes(host.toLocaleLowerCase("tr-TR")) : false);
        const videoOk = Boolean(videoAsset) && posted.isVideo && !hasSiteLink;
        const photoOk = Boolean(jpeg) && posted.isPhoto && !hasSiteLink && posted.hasPlace;
        if (!videoOk && !photoOk) {
          await fetch(
            `https://graph.facebook.com/v21.0/${facebookPostId}?${new URLSearchParams({ access_token: secrets.pageAccessToken })}`,
            { method: "DELETE" },
          ).catch(() => null);
          facebookPostId = "";
        }
      }
      if (!facebookPostId) {
        if (videoAsset) {
          const videoResult = await postFacebookVideo(
            secrets.pageId,
            secrets.pageAccessToken,
            facebookMessage(draft, host),
            videoAsset,
          ).catch((error) => ({
            ok: false as const,
            error: error instanceof Error ? error.message : "Facebook video hata",
          }));
          if (videoResult.ok) facebookPostId = videoResult.id;
          else if (jpeg) {
            const result = await postFacebook(
              secrets.pageId,
              secrets.pageAccessToken,
              facebookMessage(draft, host),
              jpeg,
              sourceJpegUrl,
            );
            if (result.ok) facebookPostId = result.id;
            else errors.push(`Facebook: ${videoResult.error} · ${result.error}`);
          } else errors.push(`Facebook: kaynak videosu/foto yok, gönderi atılmadı`);
        } else if (!jpeg) {
          errors.push(`Facebook: ${missingPhotoHint}, gönderi atılmadı`);
        } else {
          const result = await postFacebook(
            secrets.pageId,
            secrets.pageAccessToken,
            facebookMessage(draft, host),
            jpeg,
            sourceJpegUrl,
          );
          if (result.ok) facebookPostId = result.id;
          else errors.push(`Facebook: ${result.error}`);
        }
      }
    }
  }

  if (channels.includes("instagram")) {
    const account = accounts.find((item) => item.platform === "instagram");
    const secrets = parseSecrets(account?.secrets || "{}");
    const facebookAccount = accounts.find((item) => item.platform === "facebook");
    const facebookSecrets = parseSecrets(facebookAccount?.secrets || account?.secrets || "{}");
    if (!account || !secrets.igUserId || !secrets.pageAccessToken) {
      errors.push("Instagram hesabı bağlı değil");
    } else if (!instagramPostId) {
      const pageId = secrets.pageId || facebookSecrets.pageId;
      const hosted =
        jpeg && pageId
          ? await hostJpegOnFacebook(pageId, secrets.pageAccessToken, jpeg).catch(() => "")
          : "";
      const coverUrl = hosted || sourceJpegUrl;
      if (videoAsset) {
        const reel = await postInstagramReel(
          secrets.igUserId,
          secrets.pageAccessToken,
          videoAsset,
          instagramCaption(draft, host),
          coverUrl,
        );
        if (reel.ok) instagramPostId = reel.id;
        else if (jpeg) {
          const result = await postInstagram(
            secrets.igUserId,
            secrets.pageAccessToken,
            [hosted, sourceJpegUrl],
            instagramCaption(draft, host),
          );
          if (result.ok) instagramPostId = result.id;
          else errors.push(`Instagram: ${reel.error} · ${result.error}`);
        } else errors.push(`Instagram: Reels olmadı ve ${missingPhotoHint}`);
      } else if (!jpeg) {
        errors.push(`Instagram: ${missingPhotoHint}, gönderi atılmadı`);
      } else {
        const result = await postInstagram(
          secrets.igUserId,
          secrets.pageAccessToken,
          [hosted, sourceJpegUrl],
          instagramCaption(draft, host),
        );
        if (result.ok) instagramPostId = result.id;
        else errors.push(`Instagram: ${result.error}`);
      }
    }

    if (account && secrets.igUserId && secrets.pageAccessToken && !instagramStoryId) {
      const pageId = secrets.pageId || facebookSecrets.pageId;
      const hostedStory =
        storyJpeg && pageId
          ? await hostJpegOnFacebook(pageId, secrets.pageAccessToken, storyJpeg).catch(() => "")
          : "";
      const story = await postInstagramStory(secrets.igUserId, secrets.pageAccessToken, {
        imageUrls: [storyJpegUrl, hostedStory],
        videoAsset: storyStillVideo,
        preferVideo: Boolean(storyStillVideo),
      });
      if (story.ok) instagramStoryId = story.id;
      else errors.push(`Instagram hikaye: ${story.error}`);
    }
  }

  if (channels.includes("x")) {
    const account = accounts.find((item) => item.platform === "x");
    const secrets = normalizeXSecrets(parseSecrets(account?.secrets || "{}"));
    if (!account || !secrets.apiKey || !secrets.apiSecret || !secrets.accessToken || !secrets.accessSecret) {
      errors.push("X hesabı bağlı değil");
    } else if (!xPostId) {
      const mediaId = framedFeedPath ? await uploadXMedia(secrets, framedFeedPath).catch(() => null) : null;
      const result = await postX(secrets, xText(draft, link), mediaId);
      if (result.ok) {
        xPostId = result.id;
        if (sourcePhoto && !mediaId) errors.push("X: görsel yüklenemedi, metin gitti");
      } else errors.push(`X: ${result.error}`);
    }
  }

  return { facebookPostId, instagramPostId, instagramStoryId, xPostId, error: errors.join(" · ") };
}
