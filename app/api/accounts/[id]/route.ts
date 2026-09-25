import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await prisma.destinationAccount.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
