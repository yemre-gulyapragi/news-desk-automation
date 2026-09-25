import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { META_OAUTH_SCOPES, metaRedirectUri, publicOrigin, signMetaState } from "@/lib/meta-oauth";
import { parseSecrets } from "@/lib/platforms";
import { requireWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const workspaceId = new URL(request.url).searchParams.get("workspaceId") || "";
  if (!workspaceId) {
    return NextResponse.json({ error: "workspaceId gerekli" }, { status: 400 });
  }
  await requireWorkspace(workspaceId);
  const account =
    (await prisma.destinationAccount.findFirst({
      where: { workspaceId, platform: "facebook" },
    })) ||
    (await prisma.destinationAccount.findFirst({
      where: { workspaceId, platform: "instagram" },
    }));
  const secrets = parseSecrets(account?.secrets || "{}");
  const appId = (secrets.appId || process.env.META_APP_ID || "").trim();
  const configId = (secrets.oauthConfigId || process.env.META_OAUTH_CONFIG_ID || "").trim();
  if (!appId) {
    const to = new URL(`${publicOrigin(request)}/w/${workspaceId}/accounts`);
    to.searchParams.set("meta", "error");
    to.searchParams.set("reason", "Önce yeni Meta uygulamasının App ID ve gizli anahtarını kaydet.");
    return NextResponse.redirect(to);
  }
  const url = new URL("https://www.facebook.com/v21.0/dialog/oauth");
  url.searchParams.set("client_id", appId);
  url.searchParams.set("redirect_uri", metaRedirectUri(request));
  url.searchParams.set("state", signMetaState(workspaceId));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("display", "page");
  url.searchParams.set("extras", JSON.stringify({ setup: { channel: "IG_API_ONBOARDING" } }));
  if (configId) {
    url.searchParams.set("config_id", configId);
  } else {
    url.searchParams.set("scope", META_OAUTH_SCOPES);
  }
  return NextResponse.redirect(url);
}
