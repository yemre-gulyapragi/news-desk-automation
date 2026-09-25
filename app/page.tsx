import { CreateWorkflowForm } from "@/components/CreateWorkflowForm";
import { WorkflowList } from "@/components/WorkflowList";
import { listWorkspaces } from "@/lib/workspace";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const workflows = await listWorkspaces();

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-16">
      <p className="text-xs tracking-[0.18em] text-accent uppercase">Yayın masası</p>
      <h1 className="mt-2 text-3xl font-semibold">İş akışı</h1>
      <p className="mt-2 text-muted">Yeni bir iş akışı oluştur veya öncekine gir. Sadece isim yeterli.</p>

      <CreateWorkflowForm />

      <section className="mt-10">
        <h2 className="mb-3 text-sm uppercase tracking-wide text-muted">Öncekiler</h2>
        <WorkflowList workflows={workflows} />
      </section>
    </main>
  );
}
