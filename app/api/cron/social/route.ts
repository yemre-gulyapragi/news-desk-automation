import { NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron-auth";
import { releaseDueSocial } from "@/lib/publish";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function handle(request: Request) {
  if (!process.env.CRON_SECRET?.trim()) {
    return NextResponse.json({ error: "CRON_SECRET yok" }, { status: 503 });
  }
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  }
  try {
    return NextResponse.json(await releaseDueSocial());
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Sosyal kuyruk başarısız" },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
