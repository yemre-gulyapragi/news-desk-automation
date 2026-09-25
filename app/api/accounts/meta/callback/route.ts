import { after, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { metaRedirectUri, publicOrigin, readMetaState } from "@/lib/meta-oauth";
import { prepareMetaSecrets } from "@/lib/meta-token";
import { connectionStatus, parseSecrets } from "@/lib/platforms";
import { retryIncompleteSocial } from "@/lib/publish";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function fail(workspaceId: string, reason: string, request?: Request) {
  const to = new URL(`${publicOrigin(request)}/w/${workspaceId}/accounts`);
  to.searchParams.set("meta", "error");
  to.searchParams.set("reason", reason.slice(0, 180));
  return NextResponse.redirect(to);
}

async function exchangeCode(appId: string, appSecret: string, code: string, request: Request) {
  const url = new URL("https://graph.facebook.com/v21.0/oauth/access_token");
  url.searchParams.set("client_id", appId);
  url.searchParams.set("client_secret", appSecret);
  url.searchParams.set("redirect_uri", metaRedirectUri(request));
  url.searchParams.set("code", code);
  const response = await fetch(url);
  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    error?: { message?: string };
  };
  if (!data.access_token) {
    return { ok: false as const, error: data.error?.message || "Facebook yetki kodu alınamadı." };
  }
  return { ok: true as const, token: data.access_token };
}

async function saveMetaAccounts(
  workspaceId: string,
  secrets: Record<string, string>,
  pageName: string,
) {
  const handle = (pageName || "Örnek Haber").trim();
  for (const platform of ["facebook", "instagram"] as const) {
    const existing = await prisma.destinationAccount.findFirst({ where: { workspaceId, platform } });
    const platformHandle = platform === "instagram" ? handle.replace(/\s+/g, "").toLocaleLowerCase("tr-TR") : handle;
    const data = {
      displayName: handle,
      handle: platformHandle,
      secrets: JSON.stringify(secrets),
      status: connectionStatus(platform, secrets, platformHandle),
    };
    if (existing) {
      await prisma.destinationAccount.update({ where: { id: existing.id }, data });
    } else {
      await prisma.destinationAccount.create({
        data: { workspaceId, platform, ...data },
      });
    }
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const workspaceId = readMetaState(url.searchParams.get("state") || "");
  if (!workspaceId) {
    return NextResponse.redirect(`${publicOrigin(request)}/?meta=error`);
  }
  const oauthError = url.searchParams.get("error_description") || url.searchParams.get("error");
  if (oauthError) return fail(workspaceId, oauthError, request);
  const code = url.searchParams.get("code") || "";
  if (!code) return fail(workspaceId, "Facebook yetki kodu gelmedi.", request);

  const account =
    (await prisma.destinationAccount.findFirst({
      where: { workspaceId, platform: "facebook" },
    })) ||
    (await prisma.destinationAccount.findFirst({
      where: { workspaceId, platform: "instagram" },
    }));
  const current = parseSecrets(account?.secrets || "{}");
  const appId = (current.appId || process.env.META_APP_ID || "").trim();
  const appSecret = (current.appSecret || process.env.META_APP_SECRET || "").trim();
  if (!appId || !appSecret) {
    return fail(workspaceId, "Meta Uygulama ID ve gizli anahtar kayıtlı değil.", request);
  }

  const exchanged = await exchangeCode(appId, appSecret, code, request);
  if (!exchanged.ok) return fail(workspaceId, exchanged.error, request);

  const prepared = await prepareMetaSecrets({
    ...current,
    appId,
    appSecret,
    pageAccessToken: exchanged.token,
  });
  if (prepared.error) return fail(workspaceId, prepared.error, request);

  const pageName = prepared.secrets.pageName || "Örnek Haber";
  await saveMetaAccounts(workspaceId, prepared.secrets, pageName);
  after(() => retryIncompleteSocial(workspaceId).catch((error) => console.error("social retry", error)));

  const to = new URL(`${publicOrigin(request)}/w/${workspaceId}/accounts`);
  to.searchParams.set("meta", "ok");
  to.searchParams.set("note", prepared.note || "Süresiz Page token alındı. Facebook ve Instagram bağlandı.");
  return NextResponse.redirect(to);
}
