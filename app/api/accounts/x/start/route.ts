import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { publicOrigin } from "@/lib/meta-oauth";
import { parseSecrets } from "@/lib/platforms";
import { requireWorkspace } from "@/lib/workspace";
import { xAuthorizeUrl, xRedirectUri, xRequestToken } from "@/lib/x-oauth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const workspaceId = new URL(request.url).searchParams.get("workspaceId") || "";
  if (!workspaceId) {
    return NextResponse.json({ error: "workspaceId gerekli" }, { status: 400 });
  }
  await requireWorkspace(workspaceId);
  const account = await prisma.destinationAccount.findFirst({
    where: { workspaceId, platform: "x" },
  });
  const secrets = parseSecrets(account?.secrets || "{}");
  const apiKey = (secrets.apiKey || process.env.X_API_KEY || "").trim();
  const apiSecret = (secrets.apiSecret || process.env.X_API_SECRET || "").trim();
  const fail = (reason: string) => {
    const to = new URL(`${publicOrigin(request)}/w/${workspaceId}/accounts`);
    to.searchParams.set("x", "error");
    to.searchParams.set("reason", reason.slice(0, 180));
    return NextResponse.redirect(to);
  };
  if (!apiKey || !apiSecret) {
    return fail("Önce X API Key ve API Secret kaydet.");
  }

  const requested = await xRequestToken(apiKey, apiSecret, xRedirectUri(request));
  if (!requested.ok) return fail(requested.error);

  const next = {
    ...secrets,
    apiKey,
    apiSecret,
    requestToken: requested.token,
    requestTokenSecret: requested.secret,
  };
  const data = {
    displayName: account?.displayName || "X",
    handle: account?.handle || "x",
    secrets: JSON.stringify(next),
    status: "disconnected",
  };
  if (account) {
    await prisma.destinationAccount.update({ where: { id: account.id }, data });
  } else {
    await prisma.destinationAccount.create({
      data: { workspaceId, platform: "x", ...data },
    });
  }

  return NextResponse.redirect(xAuthorizeUrl(requested.token));
}
