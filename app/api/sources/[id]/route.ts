import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Kaynak ayarı: passAll (hepsi onaya düşsün), trust, linkPattern, name. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const source = await prisma.source.findUnique({ where: { id } });
  if (!source) return NextResponse.json({ error: "Kaynak bulunamadı" }, { status: 404 });
  const body = (await request.json().catch(() => ({}))) as {
    passAll?: boolean;
    trust?: string;
    linkPattern?: string;
    name?: string;
    mode?: string;
    stance?: string;
  };
  const linkPattern = typeof body.linkPattern === "string" ? body.linkPattern.trim() : source.linkPattern;
  if (linkPattern) {
    try {
      new RegExp(linkPattern, "i");
    } catch {
      return NextResponse.json({ error: "Link deseni geçerli bir düzenli ifade değil." }, { status: 400 });
    }
  }
  const updated = await prisma.source.update({
    where: { id },
    data: {
      passAll: typeof body.passAll === "boolean" ? body.passAll : source.passAll,
      trust: ["primary", "secondary", "blocked"].includes(String(body.trust)) ? String(body.trust) : source.trust,
      linkPattern,
      name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : source.name,
      mode: body.mode === "yorum" || body.mode === "haber" ? body.mode : source.mode,
      stance: ["ovucu", "elestirel", "dengeli", ""].includes(String(body.stance ?? "~")) ? String(body.stance) : source.stance,
    },
  });
  return NextResponse.json(updated);
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await prisma.source.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
