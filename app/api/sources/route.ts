import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { isSocialProfileUrl } from "@/lib/social-url";
import { requireWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const workspaceId = new URL(request.url).searchParams.get("workspaceId");
  if (!workspaceId) return NextResponse.json({ error: "workspaceId gerekli" }, { status: 400 });
  const workspace = await requireWorkspace(workspaceId);
  return NextResponse.json(workspace.sources);
}

export async function POST(request: Request) {
  const body = await request.json();
  const workspace = await requireWorkspace(String(body.workspaceId || ""));
  const platform = String(body.platform || body.type || "rss");
  const handle = String(body.handle || "").trim();
  const url = String(body.url || "").trim() || (handle ? `https://${platform}.com/${handle.replace(/^@/, "")}` : "");
  if (["instagram", "facebook", "x"].includes(platform) && isSocialProfileUrl(url)) {
    return NextResponse.json(
      { error: "Profil/sayfa akışı alınamaz. Tek gönderi linki veya RSS yapıştır." },
      { status: 400 },
    );
  }
  const source = await prisma.source.create({
    data: {
      workspaceId: workspace.id,
      type: platform === "rss" ? "rss" : platform === "web" ? "news_url" : "social_url",
      platform,
      name: String(body.name || handle || "Kaynak"),
      url,
      handle,
      trust: String(body.trust || "secondary"),
    },
  });
  return NextResponse.json(source);
}
