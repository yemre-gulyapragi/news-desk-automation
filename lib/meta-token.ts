import { MASK } from "@/lib/platforms";

type TokenInfo = {
  valid: boolean;
  type: string;
  expiresAt: number;
  profileId: string;
  error: string;
  scopes: string[];
};

type PageInfo = {
  id: string;
  name: string;
  access_token?: string;
  instagram_business_account?: { id?: string };
};

function appCreds(secrets: Record<string, string>) {
  return {
    appId: (secrets.appId || process.env.META_APP_ID || "").trim(),
    appSecret: (secrets.appSecret || process.env.META_APP_SECRET || "").trim(),
  };
}

export function incomingToken(value: unknown) {
  const token = typeof value === "string" ? value.trim() : "";
  if (!token || token === MASK) return "";
  return token;
}

export function isMetaAuthError(message: string) {
  return /cannot call api for app|on behalf of user|expire|session has expired|invalid oauth|cannot parse access token|token süresi|yetkisiz/i.test(
    message,
  );
}

export function metaAuthMessage(message: string) {
  if (/cannot call api for app|on behalf of user/i.test(message)) {
    return "Meta uygulaması bu sayfa kullanıcısıyla paylaşım yapamıyor. Yeni uygulama oluştur, App ID/Secret kaydet, Facebook ve Instagram’ı bağla.";
  }
  if (/expire|session|invalid oauth|cannot parse access token/i.test(message)) {
    return "Facebook token süresi dolmuş. Paylaşım hesaplarından yeni User token yaz.";
  }
  return message;
}

export async function validateMetaToken(token: string) {
  const response = await fetch(
    `https://graph.facebook.com/v21.0/me?${new URLSearchParams({
      fields: "id,name",
      access_token: token,
    })}`,
  );
  const data = (await response.json().catch(() => ({}))) as {
    id?: string;
    name?: string;
    error?: { message?: string };
  };
  if (!data.id || data.error) {
    const message = data.error?.message || "Facebook/Instagram token geçersiz.";
    if (/expire|session|invalid oauth|cannot parse access token/i.test(message)) {
      return {
        ok: false as const,
        error: "Token süresi dolmuş. Graph Explorer’dan yeni User token al.",
      };
    }
    return { ok: false as const, error: metaAuthMessage(message) };
  }
  return { ok: true as const, id: data.id, name: data.name || "" };
}

export async function validatePageAccess(pageId: string, token: string) {
  if (!pageId || !token) {
    return { ok: false as const, error: "Facebook Sayfa ID veya token yok." };
  }
  const response = await fetch(
    `https://graph.facebook.com/v21.0/${pageId}?${new URLSearchParams({
      fields: "id,name,instagram_business_account{id}",
      access_token: token,
    })}`,
  );
  const data = (await response.json().catch(() => ({}))) as {
    id?: string;
    name?: string;
    instagram_business_account?: { id?: string };
    error?: { message?: string };
  };
  if (!data.id || data.error) {
    return {
      ok: false as const,
      error: metaAuthMessage(data.error?.message || "Facebook sayfasına erişilemedi."),
    };
  }
  return {
    ok: true as const,
    pageId: data.id,
    pageName: data.name || "",
    igUserId: data.instagram_business_account?.id || "",
  };
}

export async function syncInstagramFromPage(secrets: Record<string, string>) {
  const live = await validatePageAccess(secrets.pageId, secrets.pageAccessToken);
  if (!live.ok) return { ok: false as const, error: live.error, secrets };
  const next = { ...secrets };
  if (live.pageName) next.pageName = live.pageName;
  next.igUserId = live.igUserId;
  if (!live.igUserId) {
    return {
      ok: false as const,
      error:
        "ornekhaber Facebook sayfasına Instagram bağlı değil. Business Suite’te Instagram’ı bu yeni sayfaya bağla. Eski Urfa/Yunus sayfasında duruyorsa önce oradan kopar.",
      secrets: next,
    };
  }
  const { appId, appSecret } = appCreds(secrets);
  const info = secrets.pageAccessToken ? await inspectToken(secrets.pageAccessToken, appId, appSecret) : { scopes: [] as string[] };
  const scopes = info.scopes || [];
  const canPublish = scopes.includes("instagram_content_publish") && scopes.includes("instagram_basic");
  if (!canPublish) {
    return {
      ok: false as const,
      error:
        "Instagram sayfaya bağlı ama yayın izni yok. Yapılandırmaya instagram_basic ve instagram_content_publish ekle, sonra Facebook ve Instagram’ı tekrar bağla.",
      secrets: next,
    };
  }
  return { ok: true as const, error: "", secrets: next };
}

async function inspectToken(token: string, appId = "", appSecret = ""): Promise<TokenInfo> {
  const access = appId && appSecret ? `${appId}|${appSecret}` : token;
  const response = await fetch(
    `https://graph.facebook.com/debug_token?${new URLSearchParams({
      input_token: token,
      access_token: access,
    })}`,
  );
  const data = (await response.json().catch(() => ({}))) as {
    data?: {
      is_valid?: boolean;
      type?: string;
      expires_at?: number;
      profile_id?: string;
      user_id?: string;
      scopes?: string[];
      granular_scopes?: { scope?: string }[];
      error?: { message?: string };
    };
    error?: { message?: string };
  };
  const info = data.data || {};
  const scopes = [
    ...(info.scopes || []),
    ...((info.granular_scopes || []).map((item) => item.scope || "").filter(Boolean)),
  ];
  return {
    valid: Boolean(info.is_valid),
    type: String(info.type || "").toUpperCase(),
    expiresAt: Number(info.expires_at || 0),
    profileId: String(info.profile_id || info.user_id || ""),
    error: info.error?.message || data.error?.message || "",
    scopes: [...new Set(scopes)],
  };
}

async function exchangeUserToken(token: string, appId: string, appSecret: string) {
  const response = await fetch(
    `https://graph.facebook.com/v21.0/oauth/access_token?${new URLSearchParams({
      grant_type: "fb_exchange_token",
      client_id: appId,
      client_secret: appSecret,
      fb_exchange_token: token,
    })}`,
  );
  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: { message?: string };
  };
  if (!data.access_token) {
    return { ok: false as const, error: data.error?.message || "60 günlük User token alınamadı." };
  }
  return { ok: true as const, token: data.access_token, expiresIn: Number(data.expires_in || 0) };
}

function preferredPageName(pageName = "") {
  const name = pageName.trim();
  if (/yunus/i.test(name)) return "Örnek Haber";
  return name || "Örnek Haber";
}

function pickPage(pages: PageInfo[], pageId = "", pageName = "") {
  const usable = pages.filter((item) => item.id && item.access_token);
  const byId = pageId ? usable.find((item) => item.id === pageId) : undefined;
  if (byId && !/yunus/i.test(byId.name || "")) return byId;
  const notYunus = usable.filter((item) => !/yunus/i.test(item.name || ""));
  const pool = notYunus.length ? notYunus : usable;
  const needle = preferredPageName(pageName).trim().toLocaleLowerCase("tr-TR");
  const byName = needle
    ? pool.find((item) => (item.name || "").toLocaleLowerCase("tr-TR") === needle)
    : undefined;
  if (byName) return byName;
  const ornek = pool.find((item) => /ornek/i.test(item.name || ""));
  if (ornek) return ornek;
  return pool.find((item) => item.instagram_business_account?.id) || pool[0];
}

async function pageTokenFromUser(userToken: string, pageId = "", pageName = "") {
  const response = await fetch(
    `https://graph.facebook.com/v21.0/me/accounts?${new URLSearchParams({
      fields: "id,name,access_token,instagram_business_account{id}",
      access_token: userToken,
    })}`,
  );
  const data = (await response.json().catch(() => ({}))) as {
    data?: PageInfo[];
    error?: { message?: string };
  };
  const page = pickPage(data.data || [], pageId, pageName);
  if (!page?.access_token || !page.id) {
    return {
      ok: false as const,
      error: metaAuthMessage(
        data.error?.message || "Sayfa token’ı alınamadı. Bu Facebook kullanıcısı sayfanın yöneticisi olmalı.",
      ),
    };
  }
  return {
    ok: true as const,
    token: page.access_token,
    pageId: page.id,
    pageName: page.name || "",
    igUserId: page.instagram_business_account?.id || "",
  };
}

function expiryNote(expiresAt: number) {
  if (!expiresAt) return "süresiz Page token";
  const hours = Math.max(0, Math.round((expiresAt * 1000 - Date.now()) / 3_600_000));
  if (hours >= 24) return `yaklaşık ${Math.round(hours / 24)} gün`;
  return `yaklaşık ${Math.max(1, hours)} saat`;
}

async function applyPageSecrets(
  secrets: Record<string, string>,
  page: { token: string; pageId: string; pageName: string; igUserId: string },
  userToken = "",
) {
  const next = { ...secrets };
  next.pageAccessToken = page.token;
  next.pageId = page.pageId;
  if (page.pageName) next.pageName = page.pageName;
  if (page.igUserId) next.igUserId = page.igUserId;
  if (userToken) next.userAccessToken = userToken;
  const live = await validatePageAccess(next.pageId, next.pageAccessToken);
  if (!live.ok) return { secrets: next, error: live.error, note: "" };
  if (live.igUserId) next.igUserId = live.igUserId;
  return { secrets: next, note: "", error: "" };
}

export async function prepareMetaSecrets(secrets: Record<string, string>) {
  const token = secrets.pageAccessToken?.trim();
  const storedUser = secrets.userAccessToken?.trim();
  if (!token && !storedUser) return { secrets, note: "" };

  const { appId, appSecret } = appCreds(secrets);
  const next = { ...secrets };
  const incoming = token || storedUser;
  const info = incoming ? await inspectToken(incoming, appId, appSecret) : { valid: false, type: "", expiresAt: 0, profileId: "", error: "" };

  if (appId && appSecret) {
    const looksLikeUser = info.type === "USER";
    if (looksLikeUser && token) {
      const longLived = await exchangeUserToken(token, appId, appSecret);
      if (!longLived.ok) return { secrets: next, note: "", error: longLived.error };
      const page = await pageTokenFromUser(longLived.token, next.pageId, preferredPageName(next.pageName));
      if (!page.ok) return { secrets: next, note: "", error: page.error };
      const applied = await applyPageSecrets(next, page, longLived.token);
      if (applied.error) return { secrets: applied.secrets, note: "", error: applied.error };
      const pageInfo = await inspectToken(page.token, appId, appSecret);
      return {
        secrets: applied.secrets,
        note: pageInfo.expiresAt
          ? `Sayfa ve Instagram yenilendi (${expiryNote(pageInfo.expiresAt)}).`
          : "Süresiz Page token alındı. Sayfa/Instagram ID güncellendi.",
      };
    }

    if (storedUser && (info.type === "PAGE" || !token)) {
      const longLived = await exchangeUserToken(storedUser, appId, appSecret).catch(() => null);
      const userToken = longLived?.ok ? longLived.token : storedUser;
      const page = await pageTokenFromUser(userToken, next.pageId, preferredPageName(next.pageName));
      if (page.ok) {
        const applied = await applyPageSecrets(next, page, userToken);
        if (!applied.error) {
          return { secrets: applied.secrets, note: "Kayıtlı User token ile sayfa token’ı yenilendi." };
        }
      }
    }
  }

  if (token && next.pageId) {
    const live = await validatePageAccess(next.pageId, token);
    if (!live.ok) return { secrets: next, note: "", error: live.error };
    if (live.igUserId) next.igUserId = live.igUserId;
    if (live.pageName) next.pageName = live.pageName;
    if (info.type === "PAGE" && info.valid && info.expiresAt) {
      return {
        secrets: next,
        note: `Bu Explorer Page token ${expiryNote(info.expiresAt)}. Süresiz için Graph Explorer’daki User token’ı yapıştır.`,
      };
    }
    if (info.type === "PAGE" && info.valid && !info.expiresAt) {
      return { secrets: next, note: "Süresiz Page token doğrulandı." };
    }
  }

  if (!token) return { secrets: next, note: "" };
  const check = await validateMetaToken(token);
  if (!check.ok) return { secrets: next, note: "", error: check.error };
  if (info.valid && info.expiresAt) {
    return {
      secrets: next,
      note: `Token ${expiryNote(info.expiresAt)}. Süresiz için Facebook App ID ve App Secret yaz, sonra Graph Explorer User token’ını kaydet.`,
    };
  }
  if (info.valid && !info.expiresAt) {
    return { secrets: next, note: "Süresiz Page token kaydedildi." };
  }
  return { secrets: next, note: "Token kaydedildi." };
}
