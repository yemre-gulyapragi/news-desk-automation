import { createHmac, timingSafeEqual } from "node:crypto";

function oauthSecret() {
  return (process.env.CRON_SECRET || process.env.META_APP_SECRET || "otomasyon-meta").trim();
}

export function publicOrigin(request?: Request) {
  const env = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");
  if (env && !/localhost|127\.0\.0\.1/i.test(env)) return env;
  if (request) {
    const url = new URL(request.url);
    const host = (request.headers.get("x-forwarded-host") || url.host).split(",")[0].trim();
    const proto = (request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "")).split(",")[0].trim();
    if (host) return `${proto}://${host}`;
  }
  return env || "http://localhost:3000";
}

export function metaRedirectUri(request?: Request) {
  return `${publicOrigin(request)}/api/accounts/meta/callback`;
}

export const META_OAUTH_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "pages_manage_metadata",
  "instagram_basic",
  "instagram_content_publish",
  "business_management",
  "public_profile",
].join(",");

export function signMetaState(workspaceId: string) {
  const payload = `${workspaceId}.${Date.now()}`;
  const sig = createHmac("sha256", oauthSecret()).update(payload).digest("hex");
  return Buffer.from(`${payload}.${sig}`).toString("base64url");
}

export function readMetaState(state: string) {
  try {
    const raw = Buffer.from(state, "base64url").toString("utf8");
    const parts = raw.split(".");
    if (parts.length !== 3) return "";
    const [workspaceId, ts, sig] = parts;
    const payload = `${workspaceId}.${ts}`;
    const expected = createHmac("sha256", oauthSecret()).update(payload).digest("hex");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return "";
    if (Date.now() - Number(ts) > 20 * 60 * 1000) return "";
    return workspaceId;
  } catch {
    return "";
  }
}
