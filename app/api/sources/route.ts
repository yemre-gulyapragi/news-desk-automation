import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { profileUrl } from "@/lib/apify";
import { isSocialProfileUrl } from "@/lib/social-url";
import { requireWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

/** Kaynaklar + son 24 saat raporu: kaynak başına taranan, taslak olan, filtrelenen. */
export async function GET(request: Request) {
  const workspaceId = new URL(request.url).searchParams.get("workspaceId");
  if (!workspaceId) return NextResponse.json({ error: "workspaceId gerekli" }, { status: 400 });
  const workspace = await requireWorkspace(workspaceId);
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const rows = await prisma.rawItem.groupBy({
    by: ["sourceId", "status"],
    where: { workspaceId, createdAt: { gte: since } },
    _count: { _all: true },
  });
  const stats = new Map<string, { scanned: number; drafted: number; skipped: number }>();
  for (const row of rows) {
    const entry = stats.get(row.sourceId) || { scanned: 0, drafted: 0, skipped: 0 };
    entry.scanned += row._count._all;
    if (row.status === "drafted") entry.drafted += row._count._all;
    if (row.status === "skipped") entry.skipped += row._count._all;
    stats.set(row.sourceId, entry);
  }
  return NextResponse.json(
    workspace.sources.map((source) => ({
      ...source,
      stats24h: stats.get(source.id) || { scanned: 0, drafted: 0, skipped: 0 },
    })),
  );
}

export async function POST(request: Request) {
  const body = await request.json();
  const workspace = await requireWorkspace(String(body.workspaceId || ""));
  const platform = String(body.platform || body.type || "rss");
  const handle = String(body.handle || "").trim();
  const mode = body.mode === "yorum" ? "yorum" : "haber";
  const stance = ["ovucu", "elestirel", "dengeli"].includes(String(body.stance)) ? String(body.stance) : "";

  // Instagram / Facebook hesabı (Apify ile takip). Kaynak adı "Ad (Instagram)": site bu ekle ana sayfada gösterir.
  if (platform === "apify_instagram" || platform === "apify_facebook") {
    const social = platform === "apify_instagram" ? "instagram" : "facebook";
    const raw = handle || String(body.url || "").trim();
    if (!raw) return NextResponse.json({ error: "Kullanıcı adı veya profil linki gerekli" }, { status: 400 });
    const label = social === "instagram" ? "Instagram" : "Facebook";
    const baseName = String(body.name || raw.replace(/^@/, "")).trim().replace(/\s*\((Instagram|Facebook)\)$/i, "");
    const source = await prisma.source.create({
      data: {
        workspaceId: workspace.id,
        type: platform,
        platform: social,
        name: `${baseName} (${label})`,
        url: profileUrl(social, raw),
        handle: raw.replace(/^@/, ""),
        trust: String(body.trust || "primary"),
        passAll: true,
        mode,
        stance: mode === "yorum" ? stance || "dengeli" : "",
      },
    });
    return NextResponse.json(source);
  }

  const url = String(body.url || "").trim() || (handle ? `https://${platform}.com/${handle.replace(/^@/, "")}` : "");
  if (["instagram", "facebook", "x"].includes(platform) && isSocialProfileUrl(url)) {
    return NextResponse.json(
      { error: "Profil/sayfa akışı alınamaz. Tek gönderi linki veya RSS yapıştır." },
      { status: 400 },
    );
  }
  const linkPattern = String(body.linkPattern || "").trim();
  if (linkPattern) {
    try {
      new RegExp(linkPattern, "i");
    } catch {
      return NextResponse.json({ error: "Link deseni geçerli bir düzenli ifade değil." }, { status: 400 });
    }
  }
  const source = await prisma.source.create({
    data: {
      workspaceId: workspace.id,
      type:
        platform === "rss"
          ? "rss"
          : platform === "html_list"
            ? "html_list"
            : platform === "web"
              ? "news_url"
              : "social_url",
      platform: platform === "html_list" ? "web" : platform,
      name: String(body.name || handle || "Kaynak"),
      url,
      handle,
      trust: String(body.trust || "secondary"),
      passAll: Boolean(body.passAll),
      linkPattern,
    },
  });
  return NextResponse.json(source);
}
