import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { isFramedAsset, jpegFromPath } from "@/lib/jpeg";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const assetId = id.replace(/\.jpe?g$/i, "");
  const asset = await prisma.draftAsset.findUnique({ where: { id: assetId } });
  if (!asset) return new NextResponse("Not found", { status: 404 });

  const jpeg = await jpegFromPath(asset.path, "", { preserve: isFramedAsset(asset) });
  if (!jpeg) return new NextResponse("Not found", { status: 404 });

  return new NextResponse(Uint8Array.from(jpeg), {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "public, max-age=86400",
    },
  });
}
