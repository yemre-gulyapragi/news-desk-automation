"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import type { DraftView } from "@/lib/types";

export default function ReadyPage() {
  const { id } = useParams<{ id: string }>();
  const [drafts, setDrafts] = useState<DraftView[]>([]);
  const [busyId, setBusyId] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const response = await fetch(`/api/drafts?workspaceId=${id}&status=ready,approved`, { cache: "no-store" });
    setDrafts(await response.json());
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  async function retry(draftId: string) {
    setBusyId(draftId);
    setMessage("");
    const response = await fetch(`/api/drafts/${draftId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "retry" }),
    });
    const updated = await response.json();
    setBusyId("");
    if (!response.ok) {
      setMessage(updated.error || "Yeniden yayın başarısız");
      return;
    }
    const fail = [updated.siteError, updated.socialError].filter(Boolean).join(" · ");
    setMessage(fail || "Eksik kanallar yeniden denendi.");
    await load();
  }

  return (
    <div>
      <PageHeader
        title="Sitede / hazır"
        description="Site hemen gider. Facebook ve Instagram sıraya girer; her 30 dakikada biri paylaşılır."
      />
      {message ? <p className="mb-4 text-sm text-muted">{message}</p> : null}
      <div className="space-y-4">
        {drafts.map((draft) => {
          const videoAsset = draft.assets.find(
            (item) =>
              !/Ornek hikaye/i.test(item.reason) &&
              (item.kind === "video" || /Kaynak videosu|Videoyu sen yükledin/i.test(item.reason) || /\.(mp4|mov|m4v)(\?|$)/i.test(item.path)),
          );
          const storyAsset = draft.assets.find((item) => item.reason === "Ornek hikaye");
          const feedAsset = draft.assets.find((item) => item.reason === "Ornek çerçeve");
          const imageAsset = feedAsset || storyAsset || draft.assets.find((item) => item !== videoAsset && !/Ornek hikaye/i.test(item.reason));
          const queued = Boolean(draft.socialQueuedAt) && (!draft.facebookPostId || !draft.instagramPostId || !draft.xPostId) && !draft.socialError;
          const failed = Boolean(draft.siteError || draft.socialError);
          return (
            <article key={draft.id} className="card grid gap-4 p-5 md:grid-cols-[160px_1fr]">
              {videoAsset ? (
                <video
                  src={`/api/video/${videoAsset.id}.mp4`}
                  poster={`/api/drafts/${draft.id}/preview/feed`}
                  controls
                  playsInline
                  className="h-36 w-full rounded-xl object-contain bg-black"
                />
              ) : imageAsset ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={`/api/drafts/${draft.id}/preview/feed`} alt="" className="h-36 w-full rounded-xl object-contain bg-black" />
              ) : (
                <div className="grid h-36 place-items-center rounded-xl bg-[#10141b] text-sm text-muted">
                  Görsel yok
                </div>
              )}
              <div>
                <p className="text-xs text-accent">Kanallar: {draft.channels.replaceAll(",", " · ")}</p>
                <h3 className="mt-1 text-lg font-medium">{draft.title}</h3>
                <p className="mt-2 text-sm text-muted">{draft.summary}</p>
                {draft.siteSlug ? (
                  <p className="mt-3 text-xs text-accent">Sitede: /haber/{draft.siteSlug}</p>
                ) : draft.siteError ? (
                  <p className="mt-3 text-xs text-danger">{draft.siteError}</p>
                ) : (
                  <p className="mt-3 text-xs text-muted">{draft.sourceName} · {draft.sourceDate}</p>
                )}
                {draft.instagramPostId ? <p className="mt-1 text-xs text-accent">Instagram: {draft.instagramPostId}</p> : queued ? <p className="mt-1 text-xs text-hold">Instagram: sırada (yoğun saatte 20, diğerinde 40 dk arayla)</p> : null}
                {draft.instagramStoryId ? <p className="mt-1 text-xs text-accent">Hikaye: {draft.instagramStoryId}</p> : queued ? <p className="mt-1 text-xs text-hold">Hikaye: sırada</p> : null}
                {draft.facebookPostId ? <p className="mt-1 text-xs text-accent">Facebook: {draft.facebookPostId}</p> : queued ? <p className="mt-1 text-xs text-hold">Facebook: sırada (yoğun saatte 20, diğerinde 40 dk arayla)</p> : null}
                {draft.xPostId ? <p className="mt-1 text-xs text-accent">X: {draft.xPostId}</p> : queued ? <p className="mt-1 text-xs text-hold">X: sırada (yoğun saatte 20, diğerinde 40 dk arayla)</p> : null}
                {draft.socialError ? <p className="mt-1 text-xs text-danger">{draft.socialError}</p> : null}
                {failed ? (
                  <button
                    className="btn mt-3"
                    disabled={busyId === draft.id}
                    type="button"
                    onClick={() => retry(draft.id)}
                  >
                    {busyId === draft.id ? "Deniyor…" : "Eksikleri yeniden yayınla"}
                  </button>
                ) : null}
              </div>
            </article>
          );
        })}
        {drafts.length === 0 ? <p className="text-muted">Henüz onaylanmış taslak yok.</p> : null}
      </div>
    </div>
  );
}
