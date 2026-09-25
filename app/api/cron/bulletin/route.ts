import { after, NextResponse } from "next/server";
import { runAllBulletinTicks } from "@/lib/bulletin/pipeline";
import { cronAuthorized } from "@/lib/cron-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Her 5 dakikada bir çağrılır; saate göre adım tetikler.
 * Üretim (TTS, Wav2Lip, ffmpeg) dakikalar alabildiği için varsayılan olarak arka planda çalışır ve hemen döner.
 * ?wait=1 ile sonucu bekler (yerel test). ?force=1&workspaceId=… saat kontrolünü atlar.
 */
async function handle(request: Request) {
  if (!process.env.CRON_SECRET?.trim()) {
    return NextResponse.json({ error: "CRON_SECRET yok" }, { status: 503 });
  }
  if (!cronAuthorized(request)) {
    return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  }
  const url = new URL(request.url);
  const force = url.searchParams.get("force") === "1";
  const wait = url.searchParams.get("wait") === "1";
  const workspaceId = url.searchParams.get("workspaceId") || undefined;
  try {
    if (wait) {
      return NextResponse.json(await runAllBulletinTicks(new Date(), { force, workspaceId }));
    }
    after(async () => {
      try {
        await runAllBulletinTicks(new Date(), { force, workspaceId });
      } catch (error) {
        console.error("bulletin cron", error);
      }
    });
    return NextResponse.json({ started: true, force, workspaceId: workspaceId || "hepsi" });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Bülten cron başarısız" },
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
