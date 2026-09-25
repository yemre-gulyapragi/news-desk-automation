import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { incomingToken } from "@/lib/meta-token";
import { metaRedirectUri } from "@/lib/meta-oauth";
import { connectionStatus, parseSecrets } from "@/lib/platforms";
import { requireWorkspace } from "@/lib/workspace";
import { xRedirectUri } from "@/lib/x-oauth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return NextResponse.json({
    metaRedirectUri: metaRedirectUri(request),
    xRedirectUri: xRedirectUri(request),
  });
}

export async function POST(request: Request) {
  const body = await request.json();
  const workspace = await requireWorkspace(String(body.workspaceId || ""));
  const appId = incomingToken(body.appId);
  const appSecret = incomingToken(body.appSecret);
  const oauthConfigId = incomingToken(body.oauthConfigId);
  if (oauthConfigId && !appId && !appSecret) {
    for (const platform of ["facebook", "instagram"] as const) {
      const existing = await prisma.destinationAccount.findFirst({
        where: { workspaceId: workspace.id, platform },
      });
      if (!existing) continue;
      const secrets = parseSecrets(existing.secrets || "{}");
      secrets.oauthConfigId = oauthConfigId;
      await prisma.destinationAccount.update({
        where: { id: existing.id },
        data: { secrets: JSON.stringify(secrets) },
      });
    }
    return NextResponse.json({
      ok: true,
      tokenNote: "Login yapılandırma kimliği kaydedildi. Şimdi Facebook ve Instagram’ı bağla.",
    });
  }
  if (!appId || !appSecret) {
    return NextResponse.json({ error: "Yeni uygulamanın App ID ve gizli anahtarını yaz." }, { status: 400 });
  }

  for (const platform of ["facebook", "instagram"] as const) {
    const existing = await prisma.destinationAccount.findFirst({
      where: { workspaceId: workspace.id, platform },
    });
    const secrets = parseSecrets(existing?.secrets || "{}");
    secrets.appId = appId;
    secrets.appSecret = appSecret;
    if (oauthConfigId) secrets.oauthConfigId = oauthConfigId;
    secrets.pageAccessToken = "";
    secrets.userAccessToken = "";
    secrets.pageId = "";
    secrets.igUserId = "";
    secrets.pageName = "";
    const handle = existing?.handle || (platform === "instagram" ? "ornekhaber" : "Örnek Haber");
    const displayName = existing?.displayName || "Örnek Haber";
    const data = {
      displayName,
      handle,
      secrets: JSON.stringify(secrets),
      status: connectionStatus(platform, secrets, handle),
    };
    if (existing) {
      await prisma.destinationAccount.update({ where: { id: existing.id }, data });
    } else {
      await prisma.destinationAccount.create({
        data: { workspaceId: workspace.id, platform, ...data },
      });
    }
  }

  return NextResponse.json({
    ok: true,
    tokenNote: "Yeni Meta uygulaması kaydedildi. Eski Urfa Sevdası token’ı silindi. Şimdi Facebook ve Instagram’ı bağla.",
  });
}
