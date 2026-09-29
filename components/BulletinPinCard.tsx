"use client";

import { useCallback, useEffect, useState } from "react";

type Pinned = { id: string; title: string; sourceName: string; status: string };

const MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"];

function longDate(date: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return match ? `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]}` : date;
}

/**
 * Sistemde olmayan önemli haberi sıradaki akşam bültenine elle ekleme. Hazırlık başlamadıysa bugünkü, başladıysa
 * yarınki bültene girer; eklenenler seçimde önce gelir. Var olan haberler Telegram'daki "Bültene ekle" ile eklenir.
 */
export function BulletinPinCard({ workspaceId }: { workspaceId: string }) {
  const [date, setDate] = useState("");
  const [items, setItems] = useState<Pinned[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [video, setVideo] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [formKey, setFormKey] = useState(0);

  const load = useCallback(async () => {
    const response = await fetch(`/api/bulletins/pin?workspaceId=${workspaceId}`, { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as { date: string; items: Pinned[] };
    setDate(data.date);
    setItems(data.items);
  }, [workspaceId]);

  useEffect(() => {
    const timer = setTimeout(load, 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const form = new FormData();
    form.append("workspaceId", workspaceId);
    form.append("title", title);
    form.append("body", body);
    if (photo) form.append("photo", photo);
    if (video) form.append("video", video);
    const response = await fetch("/api/bulletins/pin", { method: "POST", body: form });
    const data = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) {
      setMessage(data.error || "Eklenemedi");
      return;
    }
    setMessage(`${longDate(data.date)} bültenine eklendi.`);
    setTitle("");
    setBody("");
    setPhoto(null);
    setVideo(null);
    setFormKey((key) => key + 1);
    load();
  }

  async function remove(draftId: string) {
    await fetch("/api/bulletins/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId, draftId }),
    });
    load();
  }

  return (
    <section className="card mt-8 p-5">
      <h4 className="text-sm uppercase tracking-wide text-muted">Bültene haber ekle{date ? ` · ${longDate(date)} bülteni` : ""}</h4>
      <p className="mt-1 text-sm text-muted">
        Sistemde olmayan önemli bir haberi buradan ekle; bültende önce okunur. Hazırlık saati geçtiyse yarınki bültene girer.
        Sistemdeki bir haberi eklemek için Telegram’daki “🎙 Bültene ekle” düğmesine bas.
      </p>
      <form key={formKey} className="mt-3 grid gap-3" onSubmit={add}>
        <input className="field" placeholder="Başlık" value={title} onChange={(e) => setTitle(e.target.value)} required minLength={5} />
        <textarea
          className="field min-h-[110px]"
          placeholder="Haber metni (spiker iki cümlesini okur; ilk cümle kamerada, ikincisi görüntü üstünde)"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          required
          minLength={20}
        />
        <div className="flex flex-wrap gap-4 text-sm text-muted">
          <label className="grid gap-1">
            Fotoğraf (isteğe bağlı)
            <input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files?.[0] || null)} />
          </label>
          <label className="grid gap-1">
            Video (isteğe bağlı, mp4)
            <input type="file" accept="video/mp4,video/quicktime,video/webm" onChange={(e) => setVideo(e.target.files?.[0] || null)} />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn-accent btn" type="submit" disabled={busy}>
            {busy ? "Ekleniyor…" : "Bültene ekle"}
          </button>
          {message ? <span className="text-sm text-muted">{message}</span> : null}
        </div>
      </form>
      {items.length ? (
        <ul className="mt-4 space-y-2">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3 py-2 text-sm">
              <span>
                {item.title}
                <span className="ml-2 text-xs text-muted">{item.sourceName}</span>
              </span>
              <button className="btn-danger btn" type="button" onClick={() => remove(item.id)}>
                Çıkar
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-muted">Bu bültene elle eklenmiş haber yok; sistem kendi seçimini yapar.</p>
      )}
    </section>
  );
}
