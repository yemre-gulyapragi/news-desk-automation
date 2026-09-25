import { after, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { publicOrigin } from "@/lib/meta-oauth";
import { connectionStatus, parseSecrets } from "@/lib/platforms";
import { retryIncompleteSocial } from "@/lib/publish";
import { xAccessToken } from "@/lib/x-oauth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function fail(workspaceId: string, reason: string, request: Request) {
  const to = new URL(`${publicOrigin(request)}/w/${workspaceId}/accounts`);
  to.searchParams.set("x", "error");
  to.searchParams.set("reason", reason.slice(0, 180));
  return NextResponse.redirect(to);
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const oauthToken = url.searchParams.get("oauth_token") || "";
  const verifier = url.searchParams.get("oauth_verifier") || "";
  const denied = url.searchParams.get("denied");

  const accounts = await prisma.destinationAccount.findMany({ where: { platform: "x" } });
  const account = accounts.find((item) => parseSecrets(item.secrets).requestToken === oauthToken);
  const workspaceId = account?.workspaceId || "";
  if (!workspaceId) {
    return NextResponse.redirect(`${publicOrigin(request)}/?x=error`);
  }
  if (denied) return fail(workspaceId, "X yetkisi iptal edildi.", request);
  if (!oauthToken || !verifier || !account) {
    return fail(workspaceId, "X yetki kodu gelmedi.", request);
  }

  const secrets = parseSecrets(account.secrets);
  const apiKey = (secrets.apiKey || process.env.X_API_KEY || "").trim();
  const apiSecret = (secrets.apiSecret || process.env.X_API_SECRET || "").trim();
  const requestSecret = secrets.requestTokenSecret || "";
  if (!apiKey || !apiSecret || !requestSecret) {
    return fail(workspaceId, "X uygulaması veya geçici jeton eksik. Tekrar bağla.", request);
  }

  const exchanged = await xAccessToken(apiKey, apiSecret, oauthToken, requestSecret, verifier);
  if (!exchanged.ok) return fail(workspaceId, exchanged.error, request);

  const handle = exchanged.handle || account.handle || "x";
  const next = {
    ...secrets,
    apiKey,
    apiSecret,
    accessToken: exchanged.accessToken,
    accessSecret: exchanged.accessSecret,
    userId: exchanged.userId,
    requestToken: "",
    requestTokenSecret: "",
  };
  await prisma.destinationAccount.update({
    where: { id: account.id },
    data: {
      displayName: handle,
      handle,
      secrets: JSON.stringify(next),
      status: connectionStatus("x", next, handle),
    },
  });
  after(() => retryIncompleteSocial(workspaceId).catch((error) => console.error("social retry", error)));

  const to = new URL(`${publicOrigin(request)}/w/${workspaceId}/accounts`);
  to.searchParams.set("x", "ok");
  to.searchParams.set("note", `X bağlandı: @${handle}`);
  return NextResponse.redirect(to);
}
