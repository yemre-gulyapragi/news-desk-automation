"use client";

import { useState } from "react";
import type { DraftView } from "@/lib/types";

const CHANNELS = [
  { id: "site", label: "Site" },
  { id: "instagram", label: "Instagram" },
  { id: "facebook", label: "Facebook" },
  { id: "x", label: "X" },
] as const;

function kindLabel(kind: string) {
  if (kind === "person_alt") return "Alternatif kişi";
  if (kind === "topic") return "Konu görseli";
  if (kind === "ai") return "Yapay zeka";
  if (kind === "upload") return "Yükleme";
  if (kind === "video") return "Reels";
  return kind;
}

function isVideoView(item?: { kind: string; path: string; reason: string }) {
  if (!item) return false;
  return item.kind === "video" || /Kaynak videosu|Videoyu sen yükledin/i.test(item.reason) || /\.(mp4|mov|m4v)(\?|$)/i.test(item.path);
}

export function DraftCard({
  draft,
  onChanged,
}: {
  draft: DraftView;
  onChanged: () => void;
}) {
  const [title, setTitle] = useState(draft.title);
  const [summary, setSummary] = useState(draft.summary);
  const [body, setBody] = useState(draft.body);
  const [captionX, setCaptionX] = useState(draft.captionX);
  const [captionInstagram, setCaptionInstagram] = useState(draft.captionInstagram);
  const [captionFacebook, setCaptionFacebook] = useState(draft.captionFacebook);
  const [channels, setChannels] = useState(draft.channels.split(",").filter(Boolean));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(draft.siteError || draft.socialError || "");
  const videoAsset = draft.assets.find((item) => isVideoView(item) && !/Ornek hikaye/i.test(item.reason));
  const imageAsset =
    draft.assets.find((item) => /Kaynak haberi/i.test(item.reason) && !isVideoView(item)) ||
    draft.assets.find((item) => !isVideoView(item) && !/Ornek/i.test(item.reason));
  const feedAsset = draft.assets.find((item) => item.reason === "Ornek çerçeve");
  const storyAsset = draft.assets.find((item) => item.reason === "Ornek hikaye");
  const asset = videoAsset || imageAsset;

  function toggleChannel(id: string) {
    setChannels((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }

  async function patch(action: string, extra?: Record<string, unknown>) {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/drafts/${draft.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          title,
          summary,
          body,
          captionX,
          captionInstagram,
          captionFacebook,
          channels,
          ...extra,
        }),
      });
      const updated = await response.json();
      if (!response.ok) throw new Error(updated.error || "İşlem başarısız");
      const fail = [updated.siteError, updated.socialError].filter(Boolean).join(" · ");
      if (fail) setMessage(fail);
      else if (action === "approve") {
        setMessage(
            updated.facebookPostId || updated.instagramPostId || updated.xPostId
              ? "Yayınlandı"
              : "Site gitti. Facebook/Instagram/X sırada, 30 dakikada bir paylaşılır.",
        );
      } else if (action === "retry") setMessage("Yayınlandı");
      onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Hata");
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File) {
    setBusy(true);
    const data = new FormData();
    data.set("file", file);
    await fetch(`/api/drafts/${draft.id}/asset`, { method: "POST", body: data });
    setBusy(false);
    onChanged();
  }

  return (
    <article className="card overflow-hidden">
      <div className="grid gap-0 lg:grid-cols-[320px_1fr]">
        <div className="border-b border-line bg-[#10141b] lg:border-r lg:border-b-0">
          <div className="grid grid-cols-2 gap-px bg-[#1a1f28]">
            <figure className="bg-[#10141b]">
              {feedAsset || imageAsset ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/drafts/${draft.id}/preview/feed`}
                  alt=""
                  className="h-56 w-full object-contain bg-black lg:h-72"
                />
              ) : (
                <div className="flex h-56 items-center justify-center text-sm text-muted lg:h-72">Görsel yok</div>
              )}
              <figcaption className="px-2 py-1 text-center text-[10px] uppercase tracking-wide text-muted">Gönderi</figcaption>
            </figure>
            <figure className="bg-[#10141b]">
              {storyAsset || imageAsset ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/drafts/${draft.id}/preview/story`}
                  alt=""
                  className="h-56 w-full object-contain bg-black lg:h-72"
                />
              ) : (
                <div className="flex h-56 items-center justify-center text-sm text-muted lg:h-72">Hikaye yok</div>
              )}
              <figcaption className="px-2 py-1 text-center text-[10px] uppercase tracking-wide text-muted">Hikaye</figcaption>
            </figure>
          </div>
          {videoAsset ? (
            <video
              src={`/api/video/${videoAsset.id}.mp4`}
              poster={imageAsset ? `/api/media/${imageAsset.id}.jpg` : undefined}
              controls
              playsInline
              className="h-40 w-full object-contain bg-black"
            />
          ) : null}
        </div>
        <div className="space-y-4 p-5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-[#232a36] px-2 py-1">
              Kalite {draft.rawItem.qualityScore}
            </span>
            <span className="rounded-full bg-[#232a36] px-2 py-1">{draft.status}</span>
            {draft.rejectReason ? (
              <span className="rounded-full bg-[#2a1818] px-2 py-1 text-danger">Red: {draft.rejectReason}</span>
            ) : null}
            {asset ? (
              <span className="rounded-full bg-[#2a2414] px-2 py-1 text-accent">
                {kindLabel(asset.kind)}
              </span>
            ) : null}
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <section>
              <p className="mb-1 text-xs uppercase tracking-wide text-muted">Orijinal</p>
              <h3 className="text-sm font-medium text-muted">{draft.rawItem.title}</h3>
              <p className="mt-2 line-clamp-5 text-sm text-muted">{draft.rawItem.content}</p>
              <a className="mt-2 inline-block text-xs text-accent" href={draft.sourceUrl} target="_blank">
                {draft.sourceName} · {draft.sourceDate}
              </a>
            </section>
            <section className="space-y-2">
              <p className="mb-1 text-xs uppercase tracking-wide text-muted">Haber formatı</p>
              <label className="grid gap-1 text-xs text-muted">
                Başlık
                <input className="field text-sm text-white" value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label className="grid gap-1 text-xs text-muted">
                Spot
                <textarea className="field min-h-20 text-sm text-white" value={summary} onChange={(e) => setSummary(e.target.value)} />
              </label>
              <label className="grid gap-1 text-xs text-muted">
                Haber gövdesi
                <textarea className="field min-h-36 text-sm text-white" value={body} onChange={(e) => setBody(e.target.value)} />
              </label>
            </section>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <label className="grid gap-1 text-xs text-muted">
              Instagram metni
              <textarea className="field min-h-24 text-sm text-white" value={captionInstagram} onChange={(e) => setCaptionInstagram(e.target.value)} />
            </label>
            <label className="grid gap-1 text-xs text-muted">
              Facebook metni
              <textarea className="field min-h-24 text-sm text-white" value={captionFacebook} onChange={(e) => setCaptionFacebook(e.target.value)} />
            </label>
            <label className="grid gap-1 text-xs text-muted">
              X metni
              <textarea className="field min-h-24 text-sm text-white" value={captionX} onChange={(e) => setCaptionX(e.target.value)} />
            </label>
          </div>

          <div className="flex flex-wrap gap-3 text-sm">
            {CHANNELS.map((channel) => (
              <label key={channel.id} className="flex items-center gap-2 text-muted">
                <input
                  type="checkbox"
                  checked={channels.includes(channel.id)}
                  onChange={() => toggleChannel(channel.id)}
                />
                {channel.label}
              </label>
            ))}
          </div>

          {asset ? <p className="text-xs text-muted">{asset.reason}</p> : null}

          <div className="flex flex-wrap gap-2">
            {draft.status === "held" || draft.status === "rejected" ? (
              <button className="btn" disabled={busy} onClick={() => patch("restore")}>
                Kuyruğa al
              </button>
            ) : null}
            <button className="btn-ok btn" disabled={busy} onClick={() => patch("approve")}>
              Onayla ve yayınla
            </button>
            {draft.siteError || draft.socialError ? (
              <button className="btn" disabled={busy} onClick={() => patch("retry")}>
                Yeniden yayınla
              </button>
            ) : null}
            <button className="btn" disabled={busy} onClick={() => patch("edit")}>
              Kaydet
            </button>
            <button className="btn" disabled={busy} onClick={() => patch("hold")}>
              Beklet
            </button>
            <button
              className="btn-danger btn"
              disabled={busy}
              onClick={() => {
                const reason = window.prompt("Red nedeni", "Uygun değil") || "";
                if (reason) patch("reject", { rejectReason: reason });
              }}
            >
              Reddet
            </button>
            <label className="btn cursor-pointer">
              Görsel / video yükle
              <input
                type="file"
                accept="image/*,video/mp4,video/quicktime,video/webm"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) upload(file);
                }}
              />
            </label>
          </div>
          {message ? <p className="text-sm text-danger">{message}</p> : null}
        </div>
      </div>
    </article>
  );
}
