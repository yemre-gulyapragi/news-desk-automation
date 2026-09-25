"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { INFO_PLATFORMS } from "@/lib/platforms";
import { isSocialProfileUrl } from "@/lib/social-url";

type Source = {
  id: string;
  platform: string;
  name: string;
  url: string;
  handle: string;
  trust: string;
};

export default function SourcesPage() {
  const { id } = useParams<{ id: string }>();
  const [sources, setSources] = useState<Source[]>([]);
  const [platform, setPlatform] = useState("rss");
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [url, setUrl] = useState("");
  const [trust, setTrust] = useState("primary");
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
      body: JSON.stringify({ workspaceId: id, platform, name, handle, url, trust }),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error || "Kaynak eklenemedi");
      return;
    }
    setName("");
    setHandle("");
    setUrl("");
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
        description="Sağlam kaynak: RSS veya haber linki. Instagram/Facebook için yalnızca tek gönderi (/p/, /reel/, /posts/). Profil veya sayfa akışı alınmaz."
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
                  : "https://..."
          }
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
        />
        <button className="btn-accent btn md:col-span-2" type="submit">
          Kaynak ekle
        </button>
      </form>
      <div className="space-y-3">
        {sources.map((source) => (
          <div key={source.id} className="card flex flex-wrap items-center justify-between gap-3 px-5 py-4">
            <div>
              <p className="font-medium">{source.name}</p>
              <p className="text-sm text-muted">
                {source.platform} · {source.trust} · {source.handle || source.url}
              </p>
              {isSocialProfileUrl(source.url) ? (
                <p className="mt-1 text-xs text-danger">Profil linki. Tek gönderi veya RSS ile değiştir.</p>
              ) : null}
            </div>
            <button className="btn-danger btn" onClick={() => remove(source.id)}>
              Sil
            </button>
          </div>
        ))}
        {sources.length === 0 ? <p className="text-muted">Henüz bilgi hesabı yok.</p> : null}
      </div>
    </div>
  );
}
