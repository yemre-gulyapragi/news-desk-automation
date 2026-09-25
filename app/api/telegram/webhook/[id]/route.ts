import { after, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { handleTelegramUpdate, telegramSecretOk } from "@/lib/telegram";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const workspace = await prisma.workspace.findUnique({ where: { id } });
  if (!workspace?.telegramBotToken) {
    return NextResponse.json({ ok: false }, { status: 404 });
  }
  if (!telegramSecretOk(workspace.telegramBotToken, request.headers.get("x-telegram-bot-api-secret-token"))) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const update = (await request.json().catch(() => ({}))) as Parameters<typeof handleTelegramUpdate>[1];
  after(async () => {
    try {
      await handleTelegramUpdate(workspace, update);
    } catch (error) {
      console.error("telegram webhook", error);
    }
  });
  return NextResponse.json({ ok: true });
}
