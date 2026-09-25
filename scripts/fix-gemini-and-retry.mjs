import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const workspaceId = "cmty9f3x10013gbj89pplmjfi";

await prisma.aiProvider.updateMany({
  where: { workspaceId, model: { contains: "gemini-2.0" } },
  data: { model: "gemini-2.5-flash" },
});

await prisma.rawItem.deleteMany({
  where: { workspaceId, drafts: { none: {} } },
});

console.log("ok");
await prisma.$disconnect();
