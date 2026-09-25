import { prisma } from "@/lib/db";
import { identityDefaults } from "@/lib/prompt";

export type AiRuntime = {
  workspaceId: string;
  providerId: string | null;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  inputUsdPer1M: number;
  outputUsdPer1M: number;
  imageUsd: number;
};

export async function listWorkspaces() {
  return prisma.workspace.findMany({
    orderBy: { updatedAt: "desc" },
    select: { id: true, name: true, updatedAt: true, createdAt: true },
  });
}

export async function createWorkspace(name: string) {
  const identity = identityDefaults(name.trim());
  return prisma.workspace.create({
    data: {
      name: name.trim(),
      brand: identity.brand,
      tone: identity.tone,
      topics: "",
      bannedTopics: identity.bannedTopics,
      audience: identity.audience,
      contentFocus: identity.contentFocus,
      siteUrl: "",
      qualityThreshold: "dengeli",
      publishHours: "08:00-22:00",
    },
  });
}

export async function getWorkspace(id: string) {
  return prisma.workspace.findUnique({
    where: { id },
    include: {
      destinations: { orderBy: { createdAt: "desc" } },
      sources: { orderBy: { createdAt: "desc" } },
    },
  });
}

export async function requireWorkspace(id: string) {
  const workspace = await getWorkspace(id);
  if (!workspace) {
    throw new Error("İş akışı bulunamadı");
  }
  return workspace;
}

export async function getAiRuntime(workspaceId: string): Promise<AiRuntime> {
  const provider = await prisma.aiProvider.findFirst({
    where: { workspaceId },
    orderBy: { createdAt: "asc" },
  });

  return {
    workspaceId,
    providerId: provider?.id ?? null,
    openaiApiKey: provider?.apiKey ?? "",
    openaiBaseUrl: provider?.baseUrl ?? "https://api.openai.com/v1",
    openaiModel: provider?.model ?? "gpt-4o-mini",
    inputUsdPer1M: provider?.inputUsdPer1M ?? 0.15,
    outputUsdPer1M: provider?.outputUsdPer1M ?? 0.6,
    imageUsd: provider?.imageUsd ?? 0.04,
  };
}
