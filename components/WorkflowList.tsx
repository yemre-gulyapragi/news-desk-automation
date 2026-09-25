"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Workflow = { id: string; name: string };

export function WorkflowList({ workflows }: { workflows: Workflow[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState("");

  async function remove(id: string) {
    setBusyId(id);
    const response = await fetch(`/api/workflows/${id}`, { method: "DELETE" });
    setBusyId("");
    if (response.ok) router.refresh();
  }

  if (workflows.length === 0) {
    return <p className="text-sm text-muted">Henüz iş akışı yok.</p>;
  }

  return (
    <div className="space-y-2">
      {workflows.map((workflow) => (
        <div key={workflow.id} className="card flex items-center justify-between gap-3 px-5 py-4">
          <Link href={`/w/${workflow.id}`} className="min-w-0 flex-1 font-medium hover:text-accent">
            {workflow.name}
          </Link>
          <div className="flex shrink-0 items-center gap-2">
            <Link href={`/w/${workflow.id}`} className="btn">
              Gir
            </Link>
            <button
              type="button"
              className="btn-danger btn"
              disabled={busyId === workflow.id}
              onClick={() => remove(workflow.id)}
            >
              {busyId === workflow.id ? "Siliniyor…" : "Sil"}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
