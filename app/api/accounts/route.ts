import { after, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { incomingToken, prepareMetaSecrets } from "@/lib/meta-token";
import { connectionStatus, maskSecrets, mergeSecrets, parseSecrets, PUBLISH_PLATFORMS } from "@/lib/platforms";
import { retryIncompleteSocial } from "@/lib/publish";
import { requireWorkspace } from "@/lib/workspace";
import { normalizeXSecrets, verifyXCredentials } from "@/lib/x-oauth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function present(account: { secrets: string; platform: string; handle: string; id: string; displayName: string; status: string; createdAt: Date }) {
  const secrets = parseSecrets(account.secrets);
  return {
    id: account.id,
    platform: account.platform,
    displayName: account.displayName,
    handle: account.handle,
    status: account.status,
    createdAt: account.createdAt,
    secrets: maskSecrets(secrets),
    filled: Object.fromEntries(Object.entries(secrets).map(([key, value]) => [key, Boolean(value)])),
  };
}

async function upgradeMetaSecrets(platform: string, secrets: Record<string, string>) {
  if (platform !== "facebook" && platform !== "instagram") return { secrets, note: "" };
  const prepared = await prepareMetaSecrets(secrets);
  if (prepared.error) throw new Error(prepared.error);
  return { secrets: prepared.secrets, note: prepared.note };
}

async function sharePageToken(workspaceId: string, platform: string, secrets: Record<string, string>) {
  if (platform !== "facebook" && platform !== "instagram") return;
  const otherPlatform = platform === "facebook" ? "instagram" : "facebook";
  const other = await prisma.destinationAccount.findFirst({
    where: { workspaceId, platform: otherPlatform },
  });
  if (!other) return;
  const otherSecrets = parseSecrets(other.secrets);
  if (secrets.pageAccessToken?.trim()) otherSecrets.pageAccessToken = secrets.pageAccessToken;
  if (secrets.pageId) otherSecrets.pageId = secrets.pageId;
  if (secrets.appId) otherSecrets.appId = secrets.appId;
  if (secrets.appSecret) otherSecrets.appSecret = secrets.appSecret;
  if (secrets.igUserId) otherSecrets.igUserId = secrets.igUserId;
  if (secrets.userAccessToken) otherSecrets.userAccessToken = secrets.userAccessToken;
  await prisma.destinationAccount.update({
    where: { id: other.id },
    data: {
      secrets: JSON.stringify(otherSecrets),
      status: connectionStatus(other.platform, otherSecrets, other.handle),
    },
  });
}

function scheduleSocialRetry(workspaceId: string, tokenChanged: boolean) {
  if (!tokenChanged) return;
  after(async () => {
    try {
      await retryIncompleteSocial(workspaceId);
    } catch (error) {
      console.error("social retry", error);
    }
  });
}

export async function GET(request: Request) {
  const workspaceId = new URL(request.url).searchParams.get("workspaceId");
  if (!workspaceId) return NextResponse.json({ error: "workspaceId gerekli" }, { status: 400 });
  const workspace = await requireWorkspace(workspaceId);
  return NextResponse.json(workspace.destinations.map(present));
}

export async function POST(request: Request) {
  const body = await request.json();
  const workspace = await requireWorkspace(String(body.workspaceId || ""));
  const platform = String(body.platform || "");
  if (!PUBLISH_PLATFORMS[platform]) {
    return NextResponse.json({ error: "Desteklenmeyen kanal" }, { status: 400 });
  }
  let handle = String(body.handle || "").trim();
  let secrets = mergeSecrets({}, body.secrets || {});
  let tokenNote = "";
  try {
    if (platform === "x") {
      secrets = normalizeXSecrets(secrets);
      const checked = await verifyXCredentials(secrets);
      if (!checked.ok) {
        return NextResponse.json({ error: checked.error }, { status: 400 });
      }
      if (checked.handle) {
        tokenNote = `X doğrulandı: @${checked.handle}`;
        if (!handle) handle = checked.handle;
      }
    }
    const upgraded = await upgradeMetaSecrets(platform, secrets);
    secrets = upgraded.secrets;
    tokenNote = tokenNote || upgraded.note;
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Token geçersiz" },
      { status: 400 },
    );
  }
  const account = await prisma.destinationAccount.create({
    data: {
      workspaceId: workspace.id,
      platform,
      displayName: String(body.displayName || PUBLISH_PLATFORMS[platform].label),
      handle,
      secrets: JSON.stringify(secrets),
      status: connectionStatus(platform, secrets, handle),
    },
  });
  return NextResponse.json({ ...present(account), tokenNote });
}

export async function PUT(request: Request) {
  const body = await request.json();
  const current = await prisma.destinationAccount.findUnique({ where: { id: String(body.id || "") } });
  if (!current) return NextResponse.json({ error: "Hesap bulunamadı" }, { status: 404 });
  const handle = String(body.handle ?? current.handle);
  const pageTokenIncoming = Boolean(incomingToken(body.secrets?.pageAccessToken));
  const appCredsChanged = Boolean(incomingToken(body.secrets?.appId) || incomingToken(body.secrets?.appSecret));
  const tokenChanged = pageTokenIncoming || appCredsChanged;
  let secrets = mergeSecrets(parseSecrets(current.secrets), body.secrets || {});
  let tokenNote = "";
  if (current.platform === "x") {
    secrets = normalizeXSecrets(secrets);
    const incomingX = Boolean(
      incomingToken(body.secrets?.apiKey) ||
        incomingToken(body.secrets?.apiSecret) ||
        incomingToken(body.secrets?.accessToken) ||
        incomingToken(body.secrets?.accessSecret),
    );
    if (incomingX) {
      const checked = await verifyXCredentials(secrets);
      if (!checked.ok) {
        return NextResponse.json({ error: checked.error }, { status: 400 });
      }
      if (checked.handle) {
        tokenNote = `X doğrulandı: @${checked.handle}`;
      }
    }
  }
  const xVerified = current.platform === "x" && Boolean(tokenNote);
  if (appCredsChanged && !pageTokenIncoming) {
    secrets.pageAccessToken = "";
    secrets.userAccessToken = "";
    secrets.pageId = "";
    secrets.igUserId = "";
    secrets.pageName = "";
    tokenNote = "Yeni Meta uygulaması kaydedildi. Eski sayfa token’ı silindi. Şimdi Facebook ve Instagram’ı bağla.";
  } else if (pageTokenIncoming) {
    try {
      const upgraded = await upgradeMetaSecrets(current.platform, secrets);
      secrets = upgraded.secrets;
      tokenNote = upgraded.note;
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Token geçersiz" },
        { status: 400 },
      );
    }
  }
  const account = await prisma.destinationAccount.update({
    where: { id: current.id },
    data: {
      displayName: String(body.displayName ?? current.displayName),
      handle,
      secrets: JSON.stringify(secrets),
      status: connectionStatus(current.platform, secrets, handle),
    },
  });
  if (tokenChanged) await sharePageToken(current.workspaceId, current.platform, secrets);
  scheduleSocialRetry(current.workspaceId, Boolean(incomingToken(body.secrets?.pageAccessToken)) || xVerified);
  return NextResponse.json({ ...present(account), tokenNote });
}
