"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { DraftCard } from "@/components/DraftCard";
import { PageHeader } from "@/components/PageHeader";
import { withinPublishHours } from "@/lib/hours";
import type { DraftView } from "@/lib/types";

type Tab = "queue" | "held" | "rejected";

const TABS: { id: Tab; label: string; status: string }[] = [
  { id: "queue", label: "Kuyruk", status: "pending,edited" },
  { id: "held", label: "Bekleyen", status: "held" },
  { id: "rejected", label: "Reddedilen", status: "rejected" },
];

type IngestSummary = {
  scanned: number;
  created: number;
  skippedLowQuality: number;
  skippedDuplicate: number;
  skippedRewrite: number;
  errors: string[];
};

function parseSummary(raw: string): IngestSummary | null {
  try {
    const data = JSON.parse(raw) as IngestSummary;
    if (typeof data.scanned !== "number") return null;
    return data;
  } catch {
    return null;
  }
}

export default function QueuePage() {
  const { id } = useParams<{ id: string }>();
  const [tab, setTab] = useState<Tab>("queue");
  const [drafts, setDrafts] = useState<DraftView[]>([]);
  const [loading, setLoading] = useState(true);
  const [ingesting, setIngesting] = useState(false);
  const [info, setInfo] = useState("");
  const [link, setLink] = useState("");
  const [publishHours, setPublishHours] = useState("08:00-22:00");
  const [lastIngestAt, setLastIngestAt] = useState("");
  const [lastSummary, setLastSummary] = useState<IngestSummary | null>(null);

  const status = TABS.find((item) => item.id === tab)?.status || "pending,edited";

  const load = useCallback(async () => {
    setLoading(true);
    const [draftsResponse, workspaceResponse] = await Promise.all([
      fetch(`/api/drafts?workspaceId=${id}&status=${status}`, { cache: "no-store" }),
      fetch(`/api/workflows/${id}`, { cache: "no-store" }),
    ]);
    setDrafts(await draftsResponse.json());
    const workspace = await workspaceResponse.json();
    setPublishHours(workspace.publishHours || "08:00-22:00");
    setLastIngestAt(workspace.lastIngestAt || "");
    setLastSummary(parseSummary(workspace.lastIngestSummary || ""));
    setLoading(false);
  }, [id, status]);

  useEffect(() => {
    load();
  }, [load]);

  async function ingest() {
    setIngesting(true);
    setInfo("");
    const response = await fetch("/api/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: id }),
    });
    const stats = await response.json();
    if (!response.ok) {
      setInfo(stats.error || "Çekme başarısız");
    } else {
      setInfo(
        `${stats.created} taslak · ${stats.scanned} tarandı · ${stats.skippedDuplicate} tekrar · ${stats.skippedLowQuality} düşük kalite${
          stats.errors?.length ? ` · ${stats.errors.join(" | ")}` : ""
        }`,
      );
      await load();
    }
    setIngesting(false);
  }

  const inHours = withinPublishHours(publishHours);

  return (
    <div>
      <PageHeader
        title="Onay kuyruğu"
        description="Onaylayınca site hemen gider. Facebook ve Instagram 30 dakikada bir, sırayla paylaşılır."
        actions={
          <button className="btn-accent btn" disabled={ingesting} onClick={ingest}>
            {ingesting ? "Çekiliyor…" : "Şimdi çek"}
          </button>
        }
      />
      {!inHours ? (
        <p className="mb-4 text-sm text-hold">
          Yayın saati dışında ({publishHours}). Panelden onay yine çalışır; otomatik yayın bu aralıkta olur.
        </p>
      ) : null}
      {lastIngestAt || lastSummary ? (
        <p className="mb-4 text-sm text-muted">
          Son çekim: {lastIngestAt ? new Date(lastIngestAt).toLocaleString("tr-TR") : "—"}
          {lastSummary
            ? ` · ${lastSummary.created} taslak · ${lastSummary.scanned} tarandı · ${lastSummary.skippedDuplicate} tekrar · ${lastSummary.skippedLowQuality} düşük kalite${
                lastSummary.errors?.length ? ` · ${lastSummary.errors.join(" | ")}` : ""
              }`
            : ""}
        </p>
      ) : (
        <p className="mb-4 text-sm text-muted">Henüz çekim kaydı yok. Sağ üstten Şimdi çek veya cron bekleyin.</p>
      )}
      <form
        className="card mb-5 flex flex-wrap gap-3 p-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setIngesting(true);
          setInfo("");
          const response = await fetch("/api/ingest", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ workspaceId: id, url: link }),
          });
          const stats = await response.json();
          setIngesting(false);
          if (!response.ok) {
            setInfo(stats.error || "Link okunamadı");
            return;
          }
          setLink("");
          setInfo(`${stats.created} taslak eklendi`);
          await load();
        }}
      >
        <input
          className="field min-w-64 flex-1"
          placeholder="Haber veya gönderi linki yapıştır"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          required
        />
        <button className="btn" disabled={ingesting} type="submit">
          Linkten haber yap
        </button>
      </form>
      <div className="mb-5 flex flex-wrap gap-2">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`btn ${tab === item.id ? "btn-accent" : ""}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {info ? <p className="mb-4 text-sm text-muted">{info}</p> : null}
      {loading ? <p className="text-muted">Yükleniyor…</p> : null}
      {!loading && drafts.length === 0 ? (
        <div className="card p-8 text-muted">
          {tab === "queue"
            ? "Kuyruk boş. Sağ üstteki Şimdi çek düğmesine bas."
            : tab === "held"
              ? "Bekleyen taslak yok."
              : "Reddedilen taslak yok."}
        </div>
      ) : null}
      <div className="space-y-5">
        {drafts.map((draft) => (
          <DraftCard key={draft.id} draft={draft} onChanged={load} />
        ))}
      </div>
    </div>
  );
}
