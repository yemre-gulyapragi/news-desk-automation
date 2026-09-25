import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { MASK } from "@/lib/platforms";
import { requireWorkspace } from "@/lib/workspace";

export const dynamic = "force-dynamic";

function present(provider: {
  id: string;
  label: string;
  kind: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
  imageUsd: number;
}) {
  return {
    ...provider,
    apiKey: provider.apiKey ? MASK : "",
    hasKey: Boolean(provider.apiKey),
  };
}

export async function GET(request: Request) {
  const workspaceId = new URL(request.url).searchParams.get("workspaceId");
  if (!workspaceId) return NextResponse.json({ error: "workspaceId gerekli" }, { status: 400 });
  await requireWorkspace(workspaceId);

  const providers = await prisma.aiProvider.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "asc" },
  });
  const usages = await prisma.aiUsage.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    take: 40,
  });
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const [allSum, monthSum] = await Promise.all([
    prisma.aiUsage.aggregate({ where: { workspaceId }, _sum: { costUsd: true } }),
    prisma.aiUsage.aggregate({
      where: { workspaceId, createdAt: { gte: monthStart } },
      _sum: { costUsd: true },
    }),
  ]);
  const totalUsd = allSum._sum.costUsd || 0;
  const monthUsd = monthSum._sum.costUsd || 0;

  return NextResponse.json({
    providers: providers.map(present),
    usages,
    totalUsd,
    monthUsd,
  });
}

export async function POST(request: Request) {
  const body = await request.json();
  const workspace = await requireWorkspace(String(body.workspaceId || ""));
  const provider = await prisma.aiProvider.create({
    data: {
      workspaceId: workspace.id,
      label: String(body.label || "OpenAI"),
      kind: String(body.kind || "openai"),
      apiKey: String(body.apiKey || ""),
      baseUrl: String(body.baseUrl || "https://api.openai.com/v1"),
      model: String(body.model || "gpt-4o-mini"),
      inputUsdPer1M: Number(body.inputUsdPer1M ?? 0.15),
      outputUsdPer1M: Number(body.outputUsdPer1M ?? 0.6),
      imageUsd: Number(body.imageUsd ?? 0.04),
    },
  });
  return NextResponse.json(present(provider));
}

export async function PUT(request: Request) {
  const body = await request.json();
  const current = await prisma.aiProvider.findUnique({ where: { id: String(body.id || "") } });
  if (!current) return NextResponse.json({ error: "API kaydı yok" }, { status: 404 });
  const incomingKey = String(body.apiKey ?? "");
  const provider = await prisma.aiProvider.update({
    where: { id: current.id },
    data: {
      label: String(body.label ?? current.label),
      kind: String(body.kind ?? current.kind),
      apiKey: incomingKey && incomingKey !== MASK ? incomingKey : current.apiKey,
      baseUrl: String(body.baseUrl ?? current.baseUrl),
      model: String(body.model ?? current.model),
      inputUsdPer1M: Number(body.inputUsdPer1M ?? current.inputUsdPer1M),
      outputUsdPer1M: Number(body.outputUsdPer1M ?? current.outputUsdPer1M),
      imageUsd: Number(body.imageUsd ?? current.imageUsd),
    },
  });
  return NextResponse.json(present(provider));
}
