export type FieldSpec = {
  key: string;
  label: string;
  hint?: string;
  secret?: boolean;
  optional?: boolean;
};

export const PUBLISH_PLATFORMS: Record<string, { label: string; fields: FieldSpec[] }> = {
  instagram: {
    label: "Instagram",
    fields: [
      { key: "igUserId", label: "Instagram Business hesap ID", hint: "Meta Business / Graph API" },
      { key: "pageId", label: "Bağlı Facebook Sayfa ID" },
      { key: "pageAccessToken", label: "Sayfa / User erişim anahtarı", secret: true, hint: "Süresiz için User token yapıştır; App ID + Secret varsa sistem Page token üretir. İzinler: pages_show_list, pages_read_engagement, pages_manage_posts, instagram_basic, instagram_content_publish." },
      { key: "appId", label: "Meta Uygulama ID", optional: true, hint: "developers.facebook.com → uygulama → Ayarlar. Bir kez yazılır." },
      { key: "appSecret", label: "Meta Uygulama gizli anahtarı", secret: true, optional: true },
    ],
  },
  facebook: {
    label: "Facebook",
    fields: [
      { key: "pageId", label: "Facebook Sayfa ID" },
      {
        key: "pageAccessToken",
        label: "Sayfa / User erişim anahtarı",
        secret: true,
        hint: "Graph Explorer’daki User token’ı yapıştır. App ID + Secret varsa süresiz Page token üretilir.",
      },
      { key: "appId", label: "Meta Uygulama ID", optional: true, hint: "developers.facebook.com → uygulama → Ayarlar. Bir kez yazılır." },
      { key: "appSecret", label: "Meta Uygulama gizli anahtarı", secret: true, optional: true },
    ],
  },
  x: {
    label: "X",
    fields: [
      { key: "apiKey", label: "API Key", secret: true },
      { key: "apiSecret", label: "API Secret", secret: true },
      { key: "accessToken", label: "Access Token", secret: true },
      { key: "accessSecret", label: "Access Token Secret", secret: true, hint: "İstersen elle yapıştır. Tercihen üstteki “X’i bağla” ile otomatik alınır." },
    ],
  },
};

export const INFO_PLATFORMS = [
  { id: "rss", label: "RSS / haber akışı" },
  { id: "html_list", label: "Haber listesi sayfası (RSS yok)" },
  { id: "apify_instagram", label: "Instagram hesabı (takip, Apify)" },
  { id: "apify_facebook", label: "Facebook hesabı / sayfası (takip, Apify)" },
  { id: "web", label: "Haber sitesi / link" },
  { id: "instagram", label: "Instagram gönderi linki" },
  { id: "facebook", label: "Facebook gönderi linki" },
  { id: "x", label: "X gönderi linki" },
] as const;

export const MASK = "••••••••";

export function parseSecrets(raw: string): Record<string, string> {
  try {
    const value = JSON.parse(raw || "{}") as Record<string, string>;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

export function mergeSecrets(current: Record<string, string>, incoming: Record<string, string>) {
  const next = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (value && value !== MASK) next[key] = value;
  }
  return next;
}

export function connectionStatus(platform: string, secrets: Record<string, string>, handle: string) {
  const spec = PUBLISH_PLATFORMS[platform];
  if (!spec) return "disconnected";
  const filled = spec.fields
    .filter((field) => !field.optional)
    .every((field) => Boolean(secrets[field.key]?.trim()));
  return filled && handle.trim() ? "connected" : "disconnected";
}

export function maskSecrets(secrets: Record<string, string>) {
  return Object.fromEntries(Object.entries(secrets).map(([key, value]) => [key, value ? MASK : ""]));
}
