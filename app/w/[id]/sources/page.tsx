"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { INFO_PLATFORMS } from "@/lib/platforms";
import { isSocialProfileUrl } from "@/lib/social-url";

type Source = {
  id: string;
  type: string;
  platform: string;
  name: string;
  url: string;
  handle: string;
  trust: string;
  passAll: boolean;
  linkPattern: string;
  stats24h?: { scanned: number; drafted: number; skipped: number };
};

const TRUST_LABEL: Record<string, string> = { primary: "birincil", secondary: "ikincil", blocked: "yasaklı" };

export default function SourcesPage() {
  const { id } = useParams<{ id: string }>();
  const [sources, setSources] = useState<Source[]>([]);
  const [platform, setPlatform] = useState("rss");
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [url, setUrl] = useState("");
  const [trust, setTrust] = useState("primary");
  const [passAll, setPassAll] = useState(false);
  const [linkPattern, setLinkPattern] = useState("");
  const [error, setError] = useState("");

  async function load() {
    const response = await fetch(`/api/sources?workspaceId=${id}`, { cache: "no-store" });
    setSources(await response.json());
  }

  useEffect(() => {
    load();
  }, [id]);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    const response = await fetch("/api/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: id, platform, name, handle, url, trust, passAll, linkPattern }),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error || "Kaynak eklenemedi");
      return;
    }
    setName("");
    setHandle("");
    setUrl("");
    setLinkPattern("");
    setPassAll(false);
    load();
  }

  async function patch(sourceId: string, body: Partial<Pick<Source, "passAll" | "trust" | "linkPattern">>) {
    const response = await fetch(`/api/sources/${sourceId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      setError(data.error || "Güncellenemedi");
    }
    load();
  }

  async function remove(sourceId: string) {
    await fetch(`/api/sources/${sourceId}`, { method: "DELETE" });
    load();
  }

  return (
    <div>
      <PageHeader
        title="Bilgi hesapları"
        description="Sağlam kaynak: RSS, RSS'i olmayan siteler için haber listesi sayfası veya tek haber linki. Instagram/Facebook için yalnızca tek gönderi (/p/, /reel/, /posts/). “Hepsi onaya düşsün” açık kaynaklarda kalite ve yerellik filtresi uygulanmaz; her yeni haber Telegram'a gelir."
      />
      {error ? <p className="mb-4 text-sm text-danger">{error}</p> : null}
      <form className="card mb-6 grid gap-3 p-5 md:grid-cols-2" onSubmit={add}>
        <select className="field" value={platform} onChange={(e) => setPlatform(e.target.value)}>
          {INFO_PLATFORMS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        <select className="field" value={trust} onChange={(e) => setTrust(e.target.value)}>
          <option value="primary">Birincil</option>
          <option value="secondary">İkincil</option>
          <option value="blocked">Yasaklı</option>
        </select>
        <input className="field" placeholder="Görünen ad" value={name} onChange={(e) => setName(e.target.value)} required />
        <input
          className="field"
          placeholder={
            platform === "instagram"
              ? "https://www.instagram.com/p/..."
              : platform === "facebook"
                ? "https://www.facebook.com/.../posts/..."
                : platform === "x"
                  ? "https://x.com/.../status/..."
                  : platform === "html_list"
                    ? "https://www.haliliye.bel.tr/kategori/12/1/haberler"
                    : "https://..."
          }
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
        />
        {platform === "html_list" ? (
          <input
            className="field md:col-span-2"
            placeholder="Haber linki deseni (isteğe bağlı), örn. /icerik/\d+/12/"
            value={linkPattern}
            onChange={(e) => setLinkPattern(e.target.value)}
          />
        ) : null}
        <label className="flex items-center gap-2 text-sm md:col-span-2">
          <input type="checkbox" checked={passAll} onChange={(e) => setPassAll(e.target.checked)} />
          Hepsi onaya düşsün (ilçe kaynağı: filtre yok, her haber Telegram’a gelir)
        </label>
        <button className="btn-accent btn md:col-span-2" type="submit">
          Kaynak ekle
        </button>
      </form>
      <div className="space-y-3">
        {sources.map((source) => (
          <div key={source.id} className="card flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div className="min-w-0">
              <p className="font-medium">
                {source.name}
                {source.passAll ? <span className="ml-2 text-xs text-accent">· hepsi onaya</span> : null}
              </p>
              <p className="truncate text-sm text-muted">
                {source.type === "html_list" ? "liste sayfası" : source.platform} · {TRUST_LABEL[source.trust] || source.trust} ·{" "}
                {source.handle || source.url}
              </p>
              <p className="mt-1 text-xs text-muted">
                Son 24 saat: {source.stats24h?.scanned ?? 0} tarandı · {source.stats24h?.drafted ?? 0} taslak ·{" "}
                {source.stats24h?.skipped ?? 0} filtrelendi
                {source.type === "html_list" && source.linkPattern ? ` · desen ${source.linkPattern}` : ""}
              </p>
              {isSocialProfileUrl(source.url) ? (
                <p className="mt-1 text-xs text-danger">Profil linki. Tek gönderi veya RSS ile değiştir.</p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={source.passAll}
                  onChange={(e) => patch(source.id, { passAll: e.target.checked })}
                />
                Hepsi onaya
              </label>
              <button className="btn-danger btn" onClick={() => remove(source.id)}>
                Sil
              </button>
            </div>
          </div>
        ))}
        {sources.length === 0 ? <p className="text-muted">Henüz bilgi hesabı yok.</p> : null}
      </div>
    </div>
  );
}
