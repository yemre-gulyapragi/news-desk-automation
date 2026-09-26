"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import type { BulletinViewData } from "@/lib/bulletin/view";

type Candidate = {
  id: string;
  title: string;
  topicHint: string;
  qualityScore: number;
  sourceName: string;
  updatedAt: string;
};

type HistoryItem = {
  id: string;
  date: string;
  status: string;
  error: string;
  publishedAt: string | null;
  instagramPostId: string;
  instagramStoryId: string;
  facebookPostId: string;
};

type Settings = {
  bulletinEnabled: boolean;
  bulletinTime: string;
  bulletinPrepareMinutes: number;
  bulletinAutoPublish: boolean;
  bulletinNewsCount: number;
  bulletinDurationSec: number;
  bulletinAnchorMode: string;
  anchorEngine: string;
  anchorPrimaryName: string;
  anchorSecondaryName: string;
  hasTelegram: boolean;
};

type Role = "female" | "male";
const ROLES: Role[] = ["female", "male"];

type AnchorSetup = {
  mode: string;
  engine: "kaggle" | "did";
  readiness: { engine: string; ok: boolean; missing: string[] };
  roles: Record<Role, { exists: boolean; url: string; width: number; height: number; label: string; name: string }>;
};

const ENGINE_TEXT: Record<string, string> = { kaggle: "Kaggle (SadTalker, ücretsiz)", did: "D-ID (ücretli)" };
const JOB_TEXT: Record<string, string> = {
  pending: "üretiliyor",
  ready: "hazır",
  failed: "başarısız",
  skipped: "gelmedi, yerine görüntü",
};

type Payload = {
  date: string;
  settings: Settings;
  bulletin: BulletinViewData | null;
  candidates: Candidate[];
  history: HistoryItem[];
};

type ScriptItemEdit = { draftId: string; headline: string; line1: string; line2: string };

const STEPS = [
  { id: "selecting", label: "Seçim" },
  { id: "scripted", label: "Metin" },
  { id: "voiced", label: "Ses" },
  { id: "avatar_pending", label: "Spiker" },
  { id: "rendered", label: "Video" },
  { id: "awaiting_approval", label: "Onay" },
  { id: "published", label: "Yayın" },
];

const ORDER = ["selecting", "scripted", "voiced", "avatar_pending", "avatar_ready", "rendered", "awaiting_approval", "approved", "published"];

const STATUS_LABELS: Record<string, string> = {
  selecting: "Haber seçiliyor",
  scripted: "Metin hazır",
  voiced: "Ses hazır",
  avatar_pending: "Spiker bekleniyor",
  avatar_ready: "Spiker hazır",
  rendered: "Video hazır",
  awaiting_approval: "Onay bekliyor",
  approved: "Onaylandı",
  published: "Yayınlandı",
  rejected: "Reddedildi",
  failed: "Başarısız",
};

function words(text: string) {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function stepState(status: string, stepId: string) {
  if (status === "failed" || status === "rejected") return "off";
  const current = ORDER.indexOf(status);
  const step = ORDER.indexOf(stepId);
  if (step < 0 || current < 0) return "off";
  if (stepId === "published" && status === "published") return "done";
  if (step < current) return "done";
  if (step === current) return status === "published" ? "done" : "now";
  return "off";
}

function time(value: string | Date | null | undefined) {
  if (!value) return "";
  return new Date(value).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" });
}

function voiceText(provider: string, voice: string) {
  if (!provider) return "—";
  if (provider === "piper") return `Piper · ${voice}`;
  return `Edge · ${voice
    .split("+")
    .map((part) => part.trim().replace(/^tr-TR-/, "").replace(/Neural$/, ""))
    .join(" + ")}`;
}

/** Haberler sırayla: 1, 3, 5 kadın; 2, 4 erkek spiker (lib/bulletin/script.ts itemRole). */
function roleOfItem(index: number): Role {
  return index % 2 === 0 ? "female" : "male";
}

export default function BulletinPage() {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const dateParam = searchParams.get("date") || "";
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [items, setItems] = useState<ScriptItemEdit[]>([]);
  const [replacing, setReplacing] = useState<Record<string, string>>({});
  const [showLog, setShowLog] = useState(false);
  const [anchor, setAnchor] = useState<AnchorSetup | null>(null);
  const [anchorFiles, setAnchorFiles] = useState<Record<Role, File | null>>({ female: null, male: null });
  const [anchorBusy, setAnchorBusy] = useState("");
  const [anchorMessage, setAnchorMessage] = useState("");
  const editedRef = useRef(false);

  const loadAnchor = useCallback(async () => {
    const response = await fetch(`/api/bulletins/anchor?workspaceId=${id}`, { cache: "no-store" });
    if (response.ok) setAnchor((await response.json()) as AnchorSetup);
  }, [id]);

  const load = useCallback(async () => {
    const query = dateParam ? `&date=${encodeURIComponent(dateParam)}` : "";
    const response = await fetch(`/api/bulletins?workspaceId=${id}${query}`, { cache: "no-store" });
    const payload = (await response.json()) as Payload;
    setData(payload);
    if (!editedRef.current && payload.bulletin) {
      setItems(payload.bulletin.script.items.map((item) => ({ ...item })));
    }
    setLoading(false);
    await loadAnchor();
  }, [id, dateParam, loadAnchor]);

  async function anchorAction(label: string, request: () => Promise<Response>, ok: string) {
    setAnchorBusy(label);
    setAnchorMessage("");
    try {
      const response = await request();
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) setAnchorMessage(payload.error || "İşlem başarısız");
      else setAnchorMessage(payload.warning ? `${ok} ${payload.warning}` : ok);
    } catch (error) {
      setAnchorMessage(error instanceof Error ? error.message : "İşlem başarısız");
    }
    setAnchorBusy("");
    setAnchorFiles({ female: null, male: null });
    await loadAnchor();
  }

  useEffect(() => {
    const timer = setTimeout(load, 0);
    return () => clearTimeout(timer);
  }, [load]);

  // Üretim sürerken 8 sn'de bir yenile
  useEffect(() => {
    const status = data?.bulletin?.status || "";
    const producing = ["selecting", "scripted", "voiced", "avatar_pending", "avatar_ready", "rendered"].includes(status);
    if (!producing || busy) return;
    const timer = setInterval(load, 8000);
    return () => clearInterval(timer);
  }, [data?.bulletin?.status, busy, load]);

  async function call(label: string, request: () => Promise<Response>, ok: string) {
    setBusy(label);
    setMessage("");
    try {
      const response = await request();
      const payload = await response.json();
      if (!response.ok) setMessage(payload.error || "İşlem başarısız");
      else {
        setMessage(ok);
        editedRef.current = false;
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "İşlem başarısız");
    }
    setBusy("");
    await load();
  }

  const bulletin = data?.bulletin || null;
  const settings = data?.settings;
  const patch = (body: Record<string, unknown>) =>
    fetch(`/api/bulletins/${bulletin?.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const canEdit = Boolean(bulletin) && !["published"].includes(bulletin?.status || "");
  const producing = ["selecting", "scripted", "voiced", "avatar_pending", "avatar_ready", "rendered"].includes(bulletin?.status || "");
  const ready = ["awaiting_approval", "approved", "published"].includes(bulletin?.status || "") && Boolean(bulletin?.videoUrl);
  const incomplete =
    bulletin?.status === "published" && !(bulletin.instagramPostId && bulletin.instagramStoryId && bulletin.facebookPostId);

  return (
    <div>
      <PageHeader
        title="Akşam bülteni"
        description={
          settings
            ? `${settings.bulletinEnabled ? "Açık" : "Kapalı"} · yayın ${settings.bulletinTime} · hazırlık ${settings.bulletinPrepareMinutes} dk önce · ${settings.bulletinNewsCount} haber · ~${settings.bulletinDurationSec} sn · ${settings.bulletinAutoPublish ? "otomatik yayın" : "Telegram/panel onayı"}`
            : "Günün yayınlanmış haberlerinden 45 saniyelik dikey video bülten."
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={`/w/${id}/ai`} className="btn">
              Ayarlar
            </Link>
            <button
              className="btn-accent btn"
              type="button"
              disabled={Boolean(busy) || producing}
              onClick={() =>
                call(
                  "generate",
                  () =>
                    fetch("/api/bulletins", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ workspaceId: id, action: "generate", date: dateParam || undefined }),
                    }),
                  "Üretim başladı; sayfa kendini yeniler.",
                )
              }
            >
              {busy === "generate" ? "Başlatılıyor…" : bulletin ? "Baştan yeniden üret" : "Şimdi üret"}
            </button>
          </div>
        }
      />

      {settings && !settings.bulletinEnabled ? (
        <p className="mb-4 text-sm text-hold">
          Bülten kapalı; otomatik hazırlık çalışmaz. Elle üretebilirsin. Açmak için Ayarlar → Akşam bülteni.
        </p>
      ) : null}
      {settings && !settings.hasTelegram ? (
        <p className="mb-4 text-sm text-hold">Telegram bağlı değil; onay yalnızca bu panelden verilir.</p>
      ) : null}
      {message ? (
        <p className={`mb-4 text-sm ${/başarısız|hata|yok|değil/i.test(message) ? "text-danger" : "text-ok"}`}>{message}</p>
      ) : null}
      {loading ? <p className="text-muted">Yükleniyor…</p> : null}

      {dateParam ? (
        <p className="mb-4 text-sm text-muted">
          {dateParam} tarihli bülten görüntüleniyor.{" "}
          <Link href={`/w/${id}/bulten`} className="text-accent">
            Bugüne dön
          </Link>
        </p>
      ) : null}

      {!loading && !bulletin ? (
        <div className="card p-8 text-muted">
          {dateParam ? `${dateParam}` : `Bugün (${data?.date})`} için bülten henüz yok. Hazırlık saatinde otomatik başlar veya sağ üstten Şimdi üret.
          {data?.candidates.length ? ` Şu an ${data.candidates.length} aday haber var.` : " Şu an aday haber yok; önce haber yayınlanmalı."}
        </div>
      ) : null}

      {bulletin ? (
        <>
          <section className="card mb-5 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs uppercase tracking-wide text-muted">{bulletin.date}</p>
                <h3 className="mt-1 text-lg font-medium">
                  {STATUS_LABELS[bulletin.status] || bulletin.statusLabel}
                  {bulletin.scheduledFor ? <span className="ml-2 text-sm text-muted">· yayın {time(bulletin.scheduledFor)}</span> : null}
                  {bulletin.publishedAt ? <span className="ml-2 text-sm text-accent">· yayınlandı {time(bulletin.publishedAt)}</span> : null}
                </h3>
              </div>
              <div className="flex flex-wrap gap-2 text-xs text-muted">
                <span className="rounded-full border border-line px-3 py-1">Ses: {voiceText(bulletin.ttsProvider, bulletin.voice)}</span>
                <span className="rounded-full border border-line px-3 py-1">Spiker: {bulletin.anchorSummary}</span>
                {bulletin.audioDuration ? (
                  <span className="rounded-full border border-line px-3 py-1">Süre: {bulletin.audioDuration.toFixed(1)} sn</span>
                ) : null}
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              {STEPS.map((step) => {
                const state = stepState(bulletin.status, step.id);
                return (
                  <span
                    key={step.id}
                    className={`rounded-lg px-3 py-1 text-xs ${
                      state === "done"
                        ? "bg-ok/20 text-ok"
                        : state === "now"
                          ? "bg-accent/20 text-accent"
                          : "bg-[#10141b] text-muted"
                    }`}
                  >
                    {step.label}
                  </span>
                );
              })}
              {bulletin.status === "failed" ? <span className="rounded-lg bg-danger/20 px-3 py-1 text-xs text-danger">Başarısız</span> : null}
              {bulletin.status === "rejected" ? <span className="rounded-lg bg-danger/20 px-3 py-1 text-xs text-danger">Reddedildi</span> : null}
            </div>
            {bulletin.error ? <p className="mt-3 text-sm text-danger">{bulletin.error}</p> : null}
            {producing ? (
              <p className="mt-3 text-sm text-muted">
                {bulletin.status === "avatar_pending"
                  ? `Spiker videoları ${bulletin.avatarProvider === "did" ? "D-ID'de" : "Kaggle'da"} üretiliyor. ${
                      bulletin.avatarProvider === "kaggle"
                        ? bulletin.avatarClaimedAt
                          ? `Kaggle işi ${time(bulletin.avatarClaimedAt)}'de aldı.`
                          : "Henüz alınmadı; not defteri zamanında çalışmalı."
                        : ""
                    } ${bulletin.fallbackAt ? time(bulletin.fallbackAt) : "Yedeğe geçiş saatine"}'e kadar gelmeyen spikerin yerine haber görüntüsü kullanılır.`
                  : "Üretim sürüyor; sayfa kendini yeniler."}
              </p>
            ) : null}
            {bulletin.anchors.some((item) => item.status) ? (
              <div className="mt-3 flex flex-wrap gap-2 text-xs">
                {bulletin.anchors
                  .filter((item) => item.status)
                  .map((item) => (
                    <span
                      key={item.role}
                      className={`rounded-full px-3 py-1 ${
                        item.status === "ready" ? "bg-ok/20 text-ok" : item.status === "pending" ? "bg-accent/20 text-accent" : "bg-hold/20 text-hold"
                      }`}
                      title={item.error || undefined}
                    >
                      {item.role === "female" ? "Kadın" : "Erkek"} spiker{item.name ? ` (${item.name})` : ""}: {JOB_TEXT[item.status] || item.status}
                    </span>
                  ))}
              </div>
            ) : null}
            {bulletin.avatarJobError ? <p className="mt-2 text-sm text-danger">Kaggle: {bulletin.avatarJobError}</p> : null}
            {bulletin.avatarFallbackAt ? (
              <p className="mt-2 text-xs text-hold">{`Spiker beklemesi ${time(bulletin.avatarFallbackAt)}'de bırakıldı; gelmeyenin yerine haber görüntüsü kullanıldı.`}</p>
            ) : null}

            <div className="mt-4 flex flex-wrap gap-2">
              {ready && bulletin.status !== "published" ? (
                <>
                  <button className="btn-ok btn" type="button" disabled={Boolean(busy)} onClick={() => call("approve", () => patch({ action: "approve" }), "Onaylandı.")}>
                    {busy === "approve" ? "…" : bulletin.status === "approved" ? "Onaylı" : `Onayla (${settings?.bulletinTime}’da gider)`}
                  </button>
                  <button className="btn-accent btn" type="button" disabled={Boolean(busy)} onClick={() => call("publish", () => patch({ action: "publish" }), "Yayın denendi.")}>
                    {busy === "publish" ? "Yayınlanıyor…" : "Şimdi yayınla"}
                  </button>
                </>
              ) : null}
              {incomplete ? (
                <button className="btn-accent btn" type="button" disabled={Boolean(busy)} onClick={() => call("publish", () => patch({ action: "publish" }), "Eksik kanallar yeniden denendi.")}>
                  {busy === "publish" ? "Yayınlanıyor…" : "Eksikleri yeniden yayınla"}
                </button>
              ) : null}
              {bulletin.status === "avatar_pending" ? (
                <button
                  className="btn"
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => call("fallback", () => patch({ action: "fallback" }), "Beklemeden çıkıldı; montaj sürüyor.")}
                >
                  {busy === "fallback" ? "…" : "Spikerleri bekleme, gelenlerle devam et"}
                </button>
              ) : null}
              {canEdit && !producing ? (
                <button
                  className="btn"
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => call("regen", () => patch({ action: "regenerate", keepDrafts: true }), "Yeniden üretim başladı; sayfa kendini yeniler.")}
                >
                  {busy === "regen" ? "Üretiliyor…" : "Aynı haberlerle yeniden üret"}
                </button>
              ) : null}
              {canEdit && bulletin.status !== "rejected" ? (
                <button className="btn-danger btn" type="button" disabled={Boolean(busy)} onClick={() => call("reject", () => patch({ action: "reject" }), "Reddedildi.")}>
                  Reddet
                </button>
              ) : null}
              <button className="btn" type="button" onClick={() => setShowLog((value) => !value)}>
                {showLog ? "Günlüğü gizle" : `Günlük (${bulletin.log.length})`}
              </button>
            </div>
            {bulletin.status === "published" ? (
              <div className="mt-3 grid gap-1 text-xs">
                <p className={bulletin.instagramPostId ? "text-accent" : "text-muted"}>Reels: {bulletin.instagramPostId || "gitmedi"}</p>
                <p className={bulletin.instagramStoryId ? "text-accent" : "text-muted"}>Hikaye: {bulletin.instagramStoryId || "gitmedi"}</p>
                <p className={bulletin.facebookPostId ? "text-accent" : "text-muted"}>Facebook: {bulletin.facebookPostId || "gitmedi"}</p>
              </div>
            ) : null}
            {showLog ? (
              <div className="mt-4 max-h-64 space-y-1 overflow-auto rounded-xl bg-[#0e1218] p-3 text-xs">
                {bulletin.log.length === 0 ? <p className="text-muted">Günlük boş.</p> : null}
                {bulletin.log.map((entry, index) => (
                  <p key={index} className={entry.level === "error" ? "text-danger" : entry.level === "warn" ? "text-hold" : "text-muted"}>
                    {time(entry.at)} · {entry.step} · {entry.message}
                  </p>
                ))}
              </div>
            ) : null}
          </section>

          <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
            <section className="card p-4">
              <h4 className="mb-3 text-sm uppercase tracking-wide text-muted">Ön izleme</h4>
              {bulletin.videoUrl ? (
                <video
                  key={bulletin.videoUrl + bulletin.updatedAt}
                  src={bulletin.videoUrl}
                  poster={bulletin.coverUrl || undefined}
                  controls
                  playsInline
                  className="aspect-[9/16] w-full rounded-xl bg-black object-contain"
                />
              ) : (
                <div className="grid aspect-[9/16] place-items-center rounded-xl bg-[#10141b] text-sm text-muted">Video henüz yok</div>
              )}
              {bulletin.audioUrl ? (
                <audio key={bulletin.audioUrl} src={bulletin.audioUrl} controls className="mt-3 w-full" />
              ) : null}
              {bulletin.anchors.some((item) => item.videoUrl) ? (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {bulletin.anchors
                    .filter((item) => item.videoUrl)
                    .map((item) => (
                      <div key={item.role}>
                        <p className="mb-1 text-xs text-muted">{item.role === "female" ? "Kadın" : "Erkek"} spiker videosu</p>
                        <video src={item.videoUrl} controls playsInline className="aspect-[9/16] w-full rounded-lg bg-black object-contain" />
                      </div>
                    ))}
                </div>
              ) : null}
              <p className="mt-3 text-xs text-muted">
                Caption: {bulletin.script.items.length} manşet + “Bu bültende yapay zeka spiker kullanılmıştır.” Link yok.
              </p>
            </section>

            <section className="space-y-4">
              <div className="card p-5">
                <h4 className="mb-3 text-sm uppercase tracking-wide text-muted">Metin</h4>
                <p className="rounded-xl bg-[#0e1218] px-3 py-2 text-sm text-muted">
                  Kadın: {bulletin.script.intro || "—"}
                  <br />
                  Erkek: {bulletin.script.introMale || "—"}
                </p>
                <div className="mt-3 space-y-4">
                  {bulletin.drafts.map((draft, index) => {
                    const item = items.find((entry) => entry.draftId === draft.id) || {
                      draftId: draft.id,
                      headline: "",
                      line1: "",
                      line2: "",
                    };
                    const total = words(item.line1) + words(item.line2);
                    const update = (patchItem: Partial<ScriptItemEdit>) => {
                      editedRef.current = true;
                      setItems((current) => {
                        const exists = current.some((entry) => entry.draftId === draft.id);
                        const next = exists ? current : [...current, item];
                        return next.map((entry) => (entry.draftId === draft.id ? { ...entry, ...patchItem } : entry));
                      });
                    };
                    const replacement = replacing[draft.id] || "";
                    const otherCandidates = (data?.candidates || []).filter(
                      (candidate) => !bulletin.drafts.some((used) => used.id === candidate.id),
                    );
                    return (
                      <article key={draft.id} className="rounded-xl border border-line p-4">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="text-xs text-accent">
                              {index + 1}. haber · {roleOfItem(index) === "female" ? "kadın" : "erkek"} spiker · kalite {draft.qualityScore} ·{" "}
                              {draft.sourceName}
                              {draft.hasVideo ? " · kaynak videosu var" : ""}
                            </p>
                            <p className="mt-1 text-sm font-medium">{draft.title}</p>
                          </div>
                          <span className={`text-xs ${total > 18 ? "text-danger" : total > 14 ? "text-hold" : "text-muted"}`}>{total} kelime</span>
                        </div>
                        <label className="mt-3 grid gap-1 text-xs text-muted">
                          Ekran manşeti
                          <input className="field" value={item.headline} disabled={!canEdit || producing} onChange={(e) => update({ headline: e.target.value })} />
                        </label>
                        <label className="mt-2 grid gap-1 text-xs text-muted">
                          1. cümle (spiker kamerada okur)
                          <input className="field" value={item.line1} disabled={!canEdit || producing} onChange={(e) => update({ line1: e.target.value })} />
                        </label>
                        <label className="mt-2 grid gap-1 text-xs text-muted">
                          2. cümle (haber görüntüsü üstünde dış ses)
                          <input className="field" value={item.line2} disabled={!canEdit || producing} onChange={(e) => update({ line2: e.target.value })} />
                        </label>
                        {canEdit && !producing && otherCandidates.length ? (
                          <div className="mt-3 flex flex-wrap gap-2">
                            <select
                              className="field min-w-64 flex-1"
                              value={replacement}
                              onChange={(e) => setReplacing((current) => ({ ...current, [draft.id]: e.target.value }))}
                            >
                              <option value="">Bu haberi değiştir…</option>
                              {otherCandidates.map((candidate) => (
                                <option key={candidate.id} value={candidate.id}>
                                  [{candidate.qualityScore}] {candidate.title.slice(0, 80)}
                                </option>
                              ))}
                            </select>
                            <button
                              className="btn"
                              type="button"
                              disabled={!replacement || Boolean(busy)}
                              onClick={() =>
                                call(
                                  `replace-${draft.id}`,
                                  () => patch({ action: "replaceDraft", fromDraftId: draft.id, toDraftId: replacement }),
                                  "Haber değiştirildi; yeniden üretim başladı.",
                                )
                              }
                            >
                              {busy === `replace-${draft.id}` ? "Üretiliyor…" : "Değiştir ve yeniden üret"}
                            </button>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
                <p className="mt-3 rounded-xl bg-[#0e1218] px-3 py-2 text-sm text-muted">
                  Kadın: {bulletin.script.outro || "—"}
                  <br />
                  Erkek: {bulletin.script.outroMale || "—"}
                </p>
                {canEdit && !producing ? (
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    <button
                      className="btn-accent btn"
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => call("script", () => patch({ action: "script", items }), "Metin kaydedildi; ses ve video yeniden üretiliyor.")}
                    >
                      {busy === "script" ? "Üretiliyor…" : "Metni kaydet, sesi ve videoyu yeniden üret"}
                    </button>
                    <span className="text-xs text-muted">Her haber toplam 9-14 kelime; giriş ve kapanış sabittir.</span>
                  </div>
                ) : null}
              </div>
            </section>
          </div>
        </>
      ) : null}

      <section className="card mt-8 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h4 className="text-sm uppercase tracking-wide text-muted">Spikerler</h4>
            <p className="mt-1 text-sm text-muted">
              Kadın ve erkek spiker haberleri sırayla sunar: 1. cümleyi kamerada okur, 2. cümlede haberin kendi videosu/fotoğrafı tam ekran
              gelir. Her gün aynı iki fotoğraf konuşturulur. Motor:{" "}
              {anchor ? ENGINE_TEXT[anchor.engine] : "—"} (Ayarlar → Akşam bülteni).
              {anchor?.mode === "none" ? " Spiker ayarı kapalı: bülten görüntü + dış sesle çıkar." : ""}
            </p>
          </div>
          {anchor ? (
            <span className={`rounded-full px-3 py-1 text-xs ${anchor.readiness.ok ? "bg-ok/20 text-ok" : "bg-hold/20 text-hold"}`}>
              {anchor.readiness.ok ? "Motor hazır" : "Motor hazır değil"}
            </span>
          ) : null}
        </div>
        {anchor && !anchor.readiness.ok ? (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-hold">
            {anchor.readiness.missing.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : null}
        {anchorMessage ? (
          <p className={`mt-3 text-sm ${/başarısız|hata|olmalı|gerekli/i.test(anchorMessage) ? "text-danger" : "text-ok"}`}>{anchorMessage}</p>
        ) : null}
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {ROLES.map((role) => {
            const info = anchor?.roles[role];
            const file = anchorFiles[role];
            return (
              <div key={role} className="rounded-xl bg-[#0e1218] p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">
                    {role === "female" ? "Kadın spiker" : "Erkek spiker"}
                    {info?.name ? <span className="ml-2 text-muted">· {info.name}</span> : null}
                  </p>
                  <span className={`text-xs ${info?.exists ? "text-ok" : "text-hold"}`}>{info?.exists ? "Fotoğraf var" : "Fotoğraf yok"}</span>
                </div>
                {info?.exists ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={info.url} alt="" className="mt-3 aspect-[9/16] w-40 rounded-lg bg-black object-cover" />
                ) : (
                  <p className="mt-2 text-sm text-muted">
                    Dikey 9:16 (1080x1920), göğüsten yukarı, kameraya bakan, ağzı kapalı, yazısız stüdyo portresi yükle.
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="field max-w-full flex-1"
                    disabled={Boolean(anchorBusy)}
                    onChange={(e) => {
                      const picked = e.target.files?.[0] || null;
                      setAnchorFiles((current) => ({ ...current, [role]: picked }));
                    }}
                  />
                  <button
                    className="btn-accent btn"
                    type="button"
                    disabled={!file || Boolean(anchorBusy)}
                    onClick={() =>
                      anchorAction(
                        `up-${role}`,
                        () => {
                          const form = new FormData();
                          form.append("workspaceId", id);
                          form.append("role", role);
                          if (file) form.append("image", file);
                          return fetch("/api/bulletins/anchor", { method: "POST", body: form });
                        },
                        "Spiker fotoğrafı kaydedildi.",
                      )
                    }
                  >
                    {anchorBusy === `up-${role}` ? "Yükleniyor…" : "Yükle"}
                  </button>
                  {info?.exists ? (
                    <button
                      className="btn-danger btn"
                      type="button"
                      disabled={Boolean(anchorBusy)}
                      onClick={() =>
                        anchorAction(
                          `del-${role}`,
                          () => fetch(`/api/bulletins/anchor?workspaceId=${id}&role=${role}`, { method: "DELETE" }),
                          "Spiker fotoğrafı silindi.",
                        )
                      }
                    >
                      Sil
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
        <p className="mt-3 text-xs text-muted">
          Kaggle kurulumu: scripts/kaggle-anchor-notebook.md · iş kuyruğu GET /api/bulletin-jobs, yükleme POST /api/bulletin-jobs/&lt;id&gt;/upload?role=female|male.
        </p>
      </section>

      {data?.history?.length ? (
        <section className="mt-8">
          <h4 className="mb-3 text-sm uppercase tracking-wide text-muted">Geçmiş bültenler</h4>
          <div className="space-y-2">
            {data.history.map((item) => (
              <div key={item.id} className="card flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <span>
                  <Link href={`/w/${id}/bulten?date=${item.date}`} className={item.date === data.date ? "text-accent" : "hover:text-accent"}>
                    {item.date}
                  </Link>{" "}
                  · {STATUS_LABELS[item.status] || item.status}
                  {item.publishedAt ? ` · ${time(item.publishedAt)}` : ""}
                </span>
                <span className="text-xs text-muted">
                  {item.status === "published"
                    ? `Reels ${item.instagramPostId ? "✓" : "✗"} · Hikaye ${item.instagramStoryId ? "✓" : "✗"} · FB ${item.facebookPostId ? "✓" : "✗"}`
                    : item.error?.slice(0, 80) || ""}
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
