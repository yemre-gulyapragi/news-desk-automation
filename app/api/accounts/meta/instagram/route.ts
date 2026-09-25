import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { syncInstagramFromPage } from "@/lib/meta-token";
import { connectionStatus, parseSecrets } from "@/lib/platforms";
import { requireWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const workspace = await requireWorkspace(String(body.workspaceId || ""));
  const facebook = await prisma.destinationAccount.findFirst({
    where: { workspaceId: workspace.id, platform: "facebook" },
  });
  if (!facebook) {
    return NextResponse.json({ error: "Önce Facebook sayfasını bağla." }, { status: 400 });
  }

  const synced = await syncInstagramFromPage(parseSecrets(facebook.secrets || "{}"));
  if (!synced.ok) {
    return NextResponse.json({ error: synced.error }, { status: 400 });
  }

  for (const platform of ["facebook", "instagram"] as const) {
    const existing = await prisma.destinationAccount.findFirst({
      where: { workspaceId: workspace.id, platform },
    });
    const secrets = { ...parseSecrets(existing?.secrets || "{}"), ...synced.secrets };
    const handle = existing?.handle || (platform === "instagram" ? "ornekhaber" : "Örnek Haber");
    const data = {
      displayName: existing?.displayName || handle,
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
    tokenNote: "Instagram, ornekhaber Facebook sayfasından alındı. Artık oradan paylaşılır.",
  });
}
