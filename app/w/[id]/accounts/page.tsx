"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { PUBLISH_PLATFORMS } from "@/lib/platforms";

type Account = {
  id: string;
  platform: string;
  displayName: string;
  handle: string;
  status: string;
  secrets: Record<string, string>;
};

const EMPTY_SECRETS: Record<string, string> = {};

export default function AccountsPage() {
  const { id } = useParams<{ id: string }>();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [platform, setPlatform] = useState("instagram");
  const [displayName, setDisplayName] = useState("");
  const [handle, setHandle] = useState("");
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [appId, setAppId] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [oauthConfigId, setOauthConfigId] = useState("");
  const [xApiKey, setXApiKey] = useState("");
  const [xApiSecret, setXApiSecret] = useState("");
  const [metaRedirectUri, setMetaRedirectUri] = useState("");
  const [xRedirectUri, setXRedirectUri] = useState("");
  const [message, setMessage] = useState("");

  async function load() {
    const response = await fetch(`/api/accounts?workspaceId=${id}`, { cache: "no-store" });
    setAccounts(await response.json());
  }

  useEffect(() => {
    load();
    fetch("/api/accounts/meta/app", { cache: "no-store" })
      .then((response) => response.json())
      .then((data) => {
        if (data.metaRedirectUri) setMetaRedirectUri(data.metaRedirectUri);
        if (data.xRedirectUri) setXRedirectUri(data.xRedirectUri);
      })
      .catch(() => undefined);
    const query = new URLSearchParams(window.location.search);
    if (query.get("meta") === "ok") setMessage(query.get("note") || "Süresiz Page token alındı.");
    if (query.get("meta") === "error") setMessage(query.get("reason") || "Facebook bağlanamadı");
    if (query.get("x") === "ok") setMessage(query.get("note") || "X bağlandı.");
    if (query.get("x") === "error") setMessage(query.get("reason") || "X bağlanamadı");
  }, [id]);

  async function saveApp(event: React.FormEvent) {
    event.preventDefault();
    const response = await fetch("/api/accounts/meta/app", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: id, appId, appSecret }),
    });
    const saved = await response.json();
    if (!response.ok) {
      setMessage(saved.error || "Uygulama kaydedilemedi");
      return;
    }
    setAppId("");
    setAppSecret("");
    setMessage(saved.tokenNote || "Yeni uygulama kaydedildi.");
    load();
  }

  async function saveXApp(event: React.FormEvent) {
    event.preventDefault();
    const response = await fetch("/api/accounts/x/app", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: id, apiKey: xApiKey, apiSecret: xApiSecret }),
    });
    const saved = await response.json();
    if (!response.ok) {
      setMessage(saved.error || "X uygulaması kaydedilemedi");
      return;
    }
    setXApiKey("");
    setXApiSecret("");
    setMessage(saved.tokenNote || "X uygulaması kaydedildi.");
    load();
  }

  async function saveConfig(event: React.FormEvent) {
    event.preventDefault();
    const response = await fetch("/api/accounts/meta/app", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: id, oauthConfigId }),
    });
    const saved = await response.json();
    if (!response.ok) {
      setMessage(saved.error || "Yapılandırma kaydedilemedi");
      return;
    }
    setOauthConfigId("");
    setMessage(saved.tokenNote || "Yapılandırma kaydedildi.");
    load();
  }

  async function syncInstagram() {
    const response = await fetch("/api/accounts/meta/instagram", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: id }),
    });
    const saved = await response.json();
    if (!response.ok) {
      setMessage(saved.error || "Instagram alınamadı");
      return;
    }
    setMessage(saved.tokenNote || "Instagram bağlandı.");
    load();
  }

  async function add(event: React.FormEvent) {
    event.preventDefault();
    const response = await fetch("/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: id, platform, displayName, handle, secrets }),
    });
    const saved = await response.json();
    if (!response.ok) {
      setMessage(saved.error || "Kaydedilemedi");
      return;
    }
    setDisplayName("");
    setHandle("");
    setSecrets({});
    setMessage(saved.tokenNote || "Hesap kaydedildi.");
    load();
  }

  async function save(account: Account) {
    const response = await fetch("/api/accounts", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(account),
    });
    const saved = await response.json();
    if (!response.ok) {
      setMessage(saved.error || "Güncellenemedi");
      return;
    }
    setMessage(saved.tokenNote || "Güncellendi");
    load();
  }

  async function remove(accountId: string) {
    await fetch(`/api/accounts/${accountId}`, { method: "DELETE" });
    load();
  }

  const fields = PUBLISH_PLATFORMS[platform].fields;

  return (
    <div>
      <PageHeader
        title="Paylaşım hesapları"
        description="Yeni Facebook sayfası ve yeni e-posta için eski uygulama çalışmaz. Yeni Meta uygulamasını kaydet, sonra bir kez Facebook ile bağla."
      />
      {message ? (
        <p className={`mb-4 text-sm ${/dolmuş|alınamadı|geçersiz|Kaydedilemedi|Güncellenemedi|bağlanamadı|yapamıyor|yaz/i.test(message) ? "text-danger" : "text-ok"}`}>
          {message}
        </p>
      ) : null}

      <section className="card mb-8 grid gap-3 p-5">
        <h3 className="font-medium">1. Yeni Meta uygulaması</h3>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
          <li>
            ornekhaber e-postasıyla{" "}
            <a className="text-accent underline" href="https://developers.facebook.com/apps" target="_blank" rel="noreferrer">
              developers.facebook.com/apps
            </a>{" "}
            → Create app → Business → ad: <code>ornekhaber</code>
          </li>
          <li>Ürün ekle: Facebook Login. Settings → Valid OAuth Redirect URIs’e tam olarak şunu yapıştır:</li>
        </ol>
        <code className="break-all rounded-lg bg-[#12151c] px-3 py-2 text-xs">
          {metaRedirectUri || "Yükleniyor…"}
        </code>
        <p className="text-sm text-muted">
          Ayarlar → Temel’den App ID ve App Secret al. Instagram’ı yeni Facebook sayfasına Meta Business’tan bağla.
        </p>
        <form className="grid gap-3" onSubmit={saveApp}>
          <input className="field" placeholder="Yeni App ID" value={appId} onChange={(e) => setAppId(e.target.value)} required />
          <input
            className="field"
            type="password"
            placeholder="Yeni App Secret"
            value={appSecret}
            onChange={(e) => setAppSecret(e.target.value)}
            required
          />
          <button className="btn-accent btn" type="submit">
            Yeni uygulamayı kaydet
          </button>
        </form>
      </section>

      <section className="card mb-8 grid gap-3 p-5">
        <h3 className="font-medium">2. Login yapılandırması (Invalid Scopes hatası için)</h3>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
          <li>Soldan <strong>Facebook İşletme Girişi → Yapılandırmalar</strong> → oluştur.</li>
          <li>Tür: <strong>Kullanıcı erişim jetonu</strong> (User access token).</li>
          <li>Varlıklar: Facebook Sayfası + Instagram.</li>
          <li>
            İzinler: <code>pages_show_list</code>, <code>pages_read_engagement</code>, <code>pages_manage_posts</code>,{" "}
            <code>pages_manage_metadata</code>, <code>instagram_basic</code>, <code>instagram_content_publish</code>,{" "}
            <code>business_management</code>
          </li>
          <li>Oluşan Configuration ID’yi aşağı yapıştır.</li>
        </ol>
        <form className="grid gap-3" onSubmit={saveConfig}>
          <input
            className="field"
            placeholder="Configuration ID"
            value={oauthConfigId}
            onChange={(e) => setOauthConfigId(e.target.value)}
            required
          />
          <button className="btn-accent btn" type="submit">
            Yapılandırmayı kaydet
          </button>
        </form>
      </section>

      <section className="card mb-8 grid gap-3 p-5">
        <h3 className="font-medium">3. Sayfayı bağla</h3>
        <p className="text-sm text-muted">
          Önce yapılandırmayı kaydet, sonra bağla. Yeni sayfanın yöneticisi olan Facebook hesabıyla giriş yap.
        </p>
        <a className="btn-accent btn inline-flex w-fit" href={`/api/accounts/meta/start?workspaceId=${id}`}>
          Facebook ve Instagram’ı bağla
        </a>
        <button className="btn w-fit" type="button" onClick={syncInstagram}>
          Instagram’ı sayfadan al
        </button>
      </section>

      <section className="card mb-8 grid gap-3 p-5">
        <h3 className="font-medium">4. X’i bağla</h3>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
          <li>
            <a className="text-accent underline" href="https://developer.x.com/en/portal/dashboard" target="_blank" rel="noreferrer">
              developer.x.com
            </a>{" "}
            → mevcut uygulamayı aç (yeni uygulama açma)
          </li>
          <li>
            User authentication settings: izin <strong>Read and write</strong>, type <strong>Web App</strong>
          </li>
          <li>Callback URI / Redirect URL’e tam olarak şunu yapıştır:</li>
        </ol>
        <code className="break-all rounded-lg bg-[#12151c] px-3 py-2 text-xs">
          {xRedirectUri || "Yükleniyor…"}
        </code>
        <p className="text-sm text-muted">
          Bearer Token kullanma. API Key + API Secret kaydet, sonra bir kez <strong>X’i bağla</strong>. Access Token’ı panel üretir.
        </p>
        <form className="grid gap-3" onSubmit={saveXApp}>
          <input className="field" placeholder="API Key" value={xApiKey} onChange={(e) => setXApiKey(e.target.value)} required />
          <input
            className="field"
            type="password"
            placeholder="API Secret"
            value={xApiSecret}
            onChange={(e) => setXApiSecret(e.target.value)}
            required
          />
          <button className="btn-accent btn" type="submit">
            X uygulamasını kaydet
          </button>
        </form>
        <a className="btn-accent btn inline-flex w-fit" href={`/api/accounts/x/start?workspaceId=${id}`}>
          X’i bağla
        </a>
      </section>

      <form className="card mb-8 grid gap-3 p-5" onSubmit={add}>
        <div className="grid gap-3 md:grid-cols-2">
          <select className="field" value={platform} onChange={(e) => { setPlatform(e.target.value); setSecrets({}); }}>
            {Object.entries(PUBLISH_PLATFORMS).map(([key, value]) => (
              <option key={key} value={key}>
                {value.label}
              </option>
            ))}
          </select>
          <input className="field" placeholder="Görünen ad" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          <input
            className="field md:col-span-2"
            placeholder="@kullanıcı veya sayfa adı"
            value={handle}
            onChange={(e) => setHandle(e.target.value)}
            required
          />
        </div>
        {fields.map((field) => (
          <label key={field.key} className="grid gap-1 text-sm">
            {field.label}
            {field.hint ? <span className="text-xs text-muted">{field.hint}</span> : null}
            <input
              className="field"
              type={field.secret ? "password" : "text"}
              value={secrets[field.key] || ""}
              onChange={(e) => setSecrets((current) => ({ ...current, [field.key]: e.target.value }))}
            />
          </label>
        ))}
        <button className="btn-accent btn" type="submit">
          Hesabı bağla
        </button>
      </form>

      <div className="space-y-4">
        {accounts.map((account) => (
          <article key={account.id} className="card space-y-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs uppercase tracking-wide text-muted">{account.platform}</p>
                <p className="font-medium">{account.displayName || account.handle}</p>
              </div>
              <span className={`text-sm ${account.status === "connected" ? "text-ok" : "text-hold"}`}>
                {account.status === "connected" ? "Bağlı" : "Eksik bilgi"}
              </span>
            </div>
            <input
              className="field"
              value={account.handle}
              onChange={(e) =>
                setAccounts((current) =>
                  current.map((item) => (item.id === account.id ? { ...item, handle: e.target.value } : item)),
                )
              }
            />
            {(PUBLISH_PLATFORMS[account.platform]?.fields || []).map((field) => (
              <label key={field.key} className="grid gap-1 text-sm">
                {field.label}
                {field.hint ? <span className="text-xs text-muted">{field.hint}</span> : null}
                <input
                  className="field"
                  type={field.secret ? "password" : "text"}
                  value={account.secrets?.[field.key] || ""}
                  placeholder={EMPTY_SECRETS[field.key]}
                  onChange={(e) =>
                    setAccounts((current) =>
                      current.map((item) =>
                        item.id === account.id
                          ? { ...item, secrets: { ...item.secrets, [field.key]: e.target.value } }
                          : item,
                      ),
                    )
                  }
                />
              </label>
            ))}
            <div className="flex gap-2">
              <button className="btn" type="button" onClick={() => save(account)}>
                Kaydet
              </button>
              <button className="btn-danger btn" type="button" onClick={() => remove(account.id)}>
                Sil
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
