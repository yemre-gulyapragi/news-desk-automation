import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { GEMINI_DEFAULT_VOICES, geminiApiKey, isGeminiVoice } from "@/lib/bulletin/gemini-tts";
import { parseRole } from "@/lib/bulletin/avatar/kaggle";
import { synthesizeSample, type TtsProvider } from "@/lib/bulletin/tts";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Panelde "Örnek dinle": POST { workspaceId, role: female|male, provider: gemini|edge, voice? }
 * Ses dosyasını doğrudan döner (audio/wav veya audio/mpeg). Ayar kaydetmez; seçilen sesi denemek için.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { workspaceId?: string; role?: string; provider?: string; voice?: string; text?: string };
  const workspace = body.workspaceId ? await prisma.workspace.findUnique({ where: { id: body.workspaceId } }) : null;
  if (!workspace) return NextResponse.json({ error: "İş akışı bulunamadı" }, { status: 404 });
  const role = parseRole(body.role);
  if (!role) return NextResponse.json({ error: "role gerekli (female veya male)" }, { status: 400 });
  const provider: TtsProvider = body.provider === "edge" || body.provider === "piper" ? body.provider : "gemini";
  try {
    const apiKey = provider === "gemini" ? await geminiApiKey(workspace.id) : "";
    const voice = isGeminiVoice(body.voice || "") ? String(body.voice) : GEMINI_DEFAULT_VOICES[role];
    const sample = await synthesizeSample({
      provider,
      role,
      text: body.text,
      gemini: apiKey ? { apiKey, voices: { ...GEMINI_DEFAULT_VOICES, [role]: voice } } : null,
    });
    return new NextResponse(new Uint8Array(sample.buffer), {
      headers: {
        "Content-Type": sample.mime,
        "Cache-Control": "no-store",
        "X-Voice-Label": encodeURIComponent(sample.label),
      },
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Örnek üretilemedi" }, { status: 500 });
  }
}
