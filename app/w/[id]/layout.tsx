import { notFound } from "next/navigation";
import { Sidebar } from "@/components/Sidebar";
import { getWorkspace } from "@/lib/workspace";

export default async function WorkflowLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const workspace = await getWorkspace(id);
  if (!workspace) notFound();

  return (
    <div className="flex min-h-screen">
      <Sidebar workspaceId={workspace.id} name={workspace.name} />
      <main className="min-w-0 flex-1 px-8 py-8">{children}</main>
    </div>
  );
}
