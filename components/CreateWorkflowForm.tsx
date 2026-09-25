"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function CreateWorkflowForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const response = await fetch("/api/workflows", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const data = await response.json();
    setBusy(false);
    if (!response.ok) {
      setError(data.error || "Oluşturulamadı");
      return;
    }
    router.push(`/w/${data.id}`);
  }

  return (
    <form className="card mt-8 grid gap-3 p-6" onSubmit={create}>
      <label className="grid gap-1 text-sm">
        Yeni iş akışı adı
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} required placeholder="Örn. Yerel haber" />
      </label>
      <button className="btn-accent btn" disabled={busy} type="submit">
        {busy ? "Oluşturuluyor…" : "Oluştur ve gir"}
      </button>
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </form>
  );
}
