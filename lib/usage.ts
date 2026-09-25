import { prisma } from "@/lib/db";

export async function recordUsage(input: {
  workspaceId: string;
  providerId?: string | null;
  kind: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd: number;
}) {
  await prisma.aiUsage.create({
    data: {
      workspaceId: input.workspaceId,
      providerId: input.providerId || null,
      kind: input.kind,
      model: input.model,
      inputTokens: input.inputTokens || 0,
      outputTokens: input.outputTokens || 0,
      costUsd: Number(input.costUsd.toFixed(6)),
    },
  });
}

export function tokenCost(inputTokens: number, outputTokens: number, inputUsdPer1M: number, outputUsdPer1M: number) {
  return (inputTokens / 1_000_000) * inputUsdPer1M + (outputTokens / 1_000_000) * outputUsdPer1M;
}
