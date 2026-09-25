import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { incomingToken } from "@/lib/meta-token";
import { connectionStatus, parseSecrets } from "@/lib/platforms";
import { requireWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await request.json();
  const workspace = await requireWorkspace(String(body.workspaceId || ""));
  const apiKey = incomingToken(body.apiKey);
  const apiSecret = incomingToken(body.apiSecret);
  if (!apiKey || !apiSecret) {
    return NextResponse.json({ error: "X API Key ve API Secret yaz." }, { status: 400 });
  }

  const existing = await prisma.destinationAccount.findFirst({
    where: { workspaceId: workspace.id, platform: "x" },
  });
  const secrets = parseSecrets(existing?.secrets || "{}");
  secrets.apiKey = apiKey;
  secrets.apiSecret = apiSecret;
  secrets.accessToken = "";
  secrets.accessSecret = "";
  secrets.requestToken = "";
  secrets.requestTokenSecret = "";
  const handle = existing?.handle || "x";
  const data = {
    displayName: existing?.displayName || "X",
    handle,
    secrets: JSON.stringify(secrets),
    status: connectionStatus("x", secrets, handle),
  };
  if (existing) {
    await prisma.destinationAccount.update({ where: { id: existing.id }, data });
  } else {
    await prisma.destinationAccount.create({
      data: { workspaceId: workspace.id, platform: "x", ...data },
    });
  }

  return NextResponse.json({
    ok: true,
    tokenNote: "X uygulaması kaydedildi. Şimdi X’i bağla.",
  });
}
