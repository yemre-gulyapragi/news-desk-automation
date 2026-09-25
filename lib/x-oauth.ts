import { publicOrigin } from "@/lib/meta-oauth";
import { oauth1Header } from "@/lib/oauth1";

export function xRedirectUri(request?: Request) {
  return `${publicOrigin(request)}/api/accounts/x/callback`;
}

function decodeMaybe(value = "") {
  const raw = value.trim();
  if (!raw || !/%[0-9A-Fa-f]{2}/.test(raw)) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function normalizeXSecrets(secrets: Record<string, string>) {
  return {
    ...secrets,
    apiKey: decodeMaybe(secrets.apiKey),
    apiSecret: decodeMaybe(secrets.apiSecret),
    accessToken: decodeMaybe(secrets.accessToken),
    accessSecret: decodeMaybe(secrets.accessSecret),
  };
}

export async function verifyXCredentials(secrets: Record<string, string>) {
  const next = normalizeXSecrets(secrets);
  if (!next.apiKey || !next.apiSecret || !next.accessToken || !next.accessSecret) {
    return { ok: false as const, error: "X için 4 anahtar da lazım: API Key, API Secret, Access Token, Access Token Secret." };
  }
  if (/^AAAA/i.test(next.accessToken) || /^AAAA/i.test(next.apiKey)) {
    return {
      ok: false as const,
      error: "Bu Bearer Token. X paylaşımı OAuth 1.0a ister. Keys and tokens’dan Access Token + Access Token Secret üret, Bearer’ı kullanma.",
    };
  }
  const url = "https://api.twitter.com/2/users/me";
  const response = await fetch(url, {
    headers: {
      Authorization: oauth1Header({
        method: "GET",
        url,
        consumerKey: next.apiKey,
        consumerSecret: next.apiSecret,
        token: next.accessToken,
        tokenSecret: next.accessSecret,
      }),
    },
  });
  const data = (await response.json().catch(() => ({}))) as {
    data?: { id?: string; username?: string };
    detail?: string;
    title?: string;
    errors?: { message?: string }[];
  };
  if (!response.ok || !data.data?.id) {
    const message = data.detail || data.errors?.[0]?.message || data.title || `X ${response.status}`;
    if (/unauthorized/i.test(message)) {
      return {
        ok: false as const,
        error:
          "X reddetti (Unauthorized). Bearer değil, Access Token + Secret kullan. Uygulama izni Read and write olsun, token’ı yeniden üret.",
      };
    }
    return { ok: false as const, error: message };
  }
  return { ok: true as const, handle: data.data.username || "", userId: data.data.id };
}

function form(raw: string) {
  return Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>;
}

export async function xRequestToken(apiKey: string, apiSecret: string, callback: string) {
  const url = "https://api.twitter.com/oauth/request_token";
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: oauth1Header({
        method: "POST",
        url,
        consumerKey: apiKey,
        consumerSecret: apiSecret,
        extra: { oauth_callback: callback },
      }),
    },
  });
  const raw = await response.text();
  const data = form(raw);
  if (!response.ok || !data.oauth_token || !data.oauth_token_secret) {
    return { ok: false as const, error: data.detail || data.error || raw.slice(0, 180) || `X istek jetonu ${response.status}` };
  }
  return {
    ok: true as const,
    token: data.oauth_token,
    secret: data.oauth_token_secret,
  };
}

export function xAuthorizeUrl(requestToken: string) {
  return `https://api.twitter.com/oauth/authorize?oauth_token=${encodeURIComponent(requestToken)}`;
}

export async function xAccessToken(
  apiKey: string,
  apiSecret: string,
  requestToken: string,
  requestSecret: string,
  verifier: string,
) {
  const url = "https://api.twitter.com/oauth/access_token";
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: oauth1Header({
        method: "POST",
        url,
        consumerKey: apiKey,
        consumerSecret: apiSecret,
        token: requestToken,
        tokenSecret: requestSecret,
        extra: { oauth_verifier: verifier },
      }),
    },
  });
  const raw = await response.text();
  const data = form(raw);
  if (!response.ok || !data.oauth_token || !data.oauth_token_secret) {
    return { ok: false as const, error: data.detail || data.error || raw.slice(0, 180) || `X erişim jetonu ${response.status}` };
  }
  return {
    ok: true as const,
    accessToken: data.oauth_token,
    accessSecret: data.oauth_token_secret,
    handle: data.screen_name || "",
    userId: data.user_id || "",
  };
}
