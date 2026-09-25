import { NextResponse } from "next/server";
import { createWorkspace, listWorkspaces } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await listWorkspaces());
}

export async function POST(request: Request) {
  const body = await request.json();
  const name = String(body.name || "").trim();
  if (!name) {
    return NextResponse.json({ error: "İş akışı adı gerekli" }, { status: 400 });
  }
  const workspace = await createWorkspace(name);
  return NextResponse.json(workspace);
}
