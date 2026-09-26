import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { bulletinCandidateList, generateNow } from "@/lib/bulletin/pipeline";
import { istanbulDate } from "@/lib/bulletin/time";
import { bulletinView } from "@/lib/bulletin/view";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const workspaceId = url.searchParams.get("workspaceId") || "";
  if (!workspaceId) return NextResponse.json({ error: "workspaceId gerekli" }, { status: 400 });
  const date = url.searchParams.get("date") || istanbulDate();
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });

  const [bulletin, history] = await Promise.all([
    prisma.bulletin.findUnique({ where: { workspaceId_date: { workspaceId, date } } }),
    prisma.bulletin.findMany({
      where: { workspaceId },
      orderBy: { date: "desc" },
      take: 14,
      select: {
        id: true,
        date: true,
        status: true,
        error: true,
        publishedAt: true,
        instagramPostId: true,
        instagramStoryId: true,
        facebookPostId: true,
      },
    }),
  ]);
  const candidates = await bulletinCandidateList(workspaceId, date, workspace.bulletinNewsCount || 5).catch(() => []);
  return NextResponse.json({
    date,
    settings: {
      bulletinEnabled: workspace.bulletinEnabled,
      bulletinTime: workspace.bulletinTime,
      bulletinPrepareMinutes: workspace.bulletinPrepareMinutes,
      bulletinAutoPublish: workspace.bulletinAutoPublish,
      bulletinNewsCount: workspace.bulletinNewsCount,
      bulletinDurationSec: workspace.bulletinDurationSec,
      bulletinAnchorMode: workspace.bulletinAnchorMode === "none" ? "none" : "auto",
      anchorEngine: workspace.anchorEngine === "did" ? "did" : "kaggle",
      anchorPrimaryName: workspace.anchorPrimaryName,
      anchorSecondaryName: workspace.anchorSecondaryName,
      hasTelegram: Boolean(workspace.telegramBotToken && workspace.telegramChatId),
    },
    bulletin: bulletin ? await bulletinView(bulletin) : null,
    candidates,
    history,
  });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { workspaceId?: string; action?: string; date?: string };
  const workspaceId = String(body.workspaceId || "");
  if (!workspaceId) return NextResponse.json({ error: "workspaceId gerekli" }, { status: 400 });
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  const action = String(body.action || "generate");
  if (action !== "generate") return NextResponse.json({ error: "Geçersiz işlem" }, { status: 400 });
  try {
    // Üretim arka planda sürer (Wav2Lip dakikalar alabilir); panel durumu yenileyerek izler.
    const bulletin = await generateNow(workspaceId, body.date || istanbulDate(), { background: true });
    return NextResponse.json(await bulletinView(bulletin));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Bülten üretilemedi" },
      { status: 500 },
    );
  }
}
