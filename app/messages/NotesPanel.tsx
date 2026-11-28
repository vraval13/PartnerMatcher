"use client";

import { useEffect, useState } from "react";
import type { ActionOwner, SessionNote } from "@/lib/ai/session-notes";

const MAX_EXTRA = 2000;

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function ownerLabel(owner: ActionOwner, mine: boolean, partnerName: string) {
  if (owner === "both") return "Both";
  const isAuthor = owner === "author";
  return isAuthor === mine ? "You" : partnerName;
}

function noteDate(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function NotesPanel({
  connectionId,
  partnerName,
  canGenerate,
  onClose,
}: {
  connectionId: string;
  partnerName: string;
  canGenerate: boolean;
  onClose: () => void;
}) {
  const [notes, setNotes] = useState<SessionNote[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [extra, setExtra] = useState("");
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ notes: SessionNote[] }>(`/api/v1/connections/${connectionId}/notes`).then(
      (data) => !cancelled && setNotes(data.notes),
      (e: Error) => !cancelled && setLoadError(e.message)
    );
    return () => {
      cancelled = true;
    };
  }, [connectionId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function generate() {
    setGenerating(true);
    setGenError(null);
    try {
      const { note } = await api<{ note: SessionNote }>(
        `/api/v1/connections/${connectionId}/notes`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ extra_notes: extra.trim() || undefined }),
        }
      );
      setNotes((prev) => [note, ...(prev ?? [])]);
      setExtra("");
    } catch (e) {
      setGenError((e as Error).message);
    } finally {
      setGenerating(false);
    }
  }

  async function remove(id: string) {
    if (!window.confirm("Delete these notes? Your partner will no longer see them.")) return;
    try {
      await api(`/api/v1/connections/${connectionId}/notes/${id}`, { method: "DELETE" });
      setNotes((prev) => prev?.filter((n) => n.id !== id) ?? null);
    } catch (e) {
      setGenError((e as Error).message);
    }
  }

  return (
    <aside
      role="dialog"
      aria-label="Session notes"
      className="absolute inset-y-0 right-0 z-20 flex w-full max-w-md flex-col border-l shadow-2xl"
      style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" }}
    >
      <header
        className="flex items-center justify-between gap-3 border-b px-5 py-4"
        style={{ borderColor: "var(--border-card)" }}
      >
        <div>
          <p className="font-semibold" style={{ color: "var(--text-heading)" }}>
            Session notes
          </p>
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            AI summaries shared with {partnerName}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close notes"
          className="flex h-8 w-8 items-center justify-center rounded-lg border text-lg leading-none transition hover:opacity-80"
          style={{ borderColor: "var(--border-card)", color: "var(--text-sub)" }}
        >
          ×
        </button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {/* Generate */}
        <section
          className="rounded-2xl border p-4"
          style={{
            backgroundColor: "var(--brand-soft-bg)",
            borderColor: "var(--brand-soft-border)",
          }}
        >
          <p className="text-sm font-semibold" style={{ color: "var(--text-heading)" }}>
            ✨ Summarise this session
          </p>
          <p className="mt-1 text-xs leading-5" style={{ color: "var(--text-muted)" }}>
            Gemini reads your recent chat and writes a summary, action items and a plan for next
            time. Video calls aren&apos;t recorded, so add what you covered on the call.
          </p>
          <label className="mt-3 block">
            <span className="text-xs font-medium" style={{ color: "var(--text-sub)" }}>
              What did you cover in the call? (optional)
            </span>
            <textarea
              value={extra}
              onChange={(e) => setExtra(e.target.value.slice(0, MAX_EXTRA))}
              rows={3}
              disabled={!canGenerate || generating}
              placeholder="e.g. Went through MapReduce shuffle, both stuck on combiners…"
              className="mt-1 w-full resize-y rounded-xl border px-3 py-2 text-sm outline-none focus:border-[var(--brand)] disabled:opacity-60"
              style={{
                backgroundColor: "var(--bg-card)",
                borderColor: "var(--border-row)",
                color: "var(--text-sub)",
              }}
            />
          </label>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[11px] tabular-nums" style={{ color: "var(--text-footer)" }}>
              {extra.length}/{MAX_EXTRA}
            </span>
            <button
              type="button"
              onClick={() => void generate()}
              disabled={!canGenerate || generating}
              className="rounded-xl px-4 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50"
              style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
            >
              {generating ? "Summarising…" : "Generate notes"}
            </button>
          </div>
          {!canGenerate && (
            <p className="mt-2 text-xs" style={{ color: "var(--text-muted)" }}>
              Notes can be created once the request is accepted.
            </p>
          )}
          {genError && (
            <p role="alert" className="mt-2 text-xs font-medium" style={{ color: "#dc2626" }}>
              {genError}
            </p>
          )}
        </section>

        {/* List */}
        {notes === null && !loadError && (
          <p className="py-6 text-center text-sm" style={{ color: "var(--text-muted)" }}>
            Loading notes…
          </p>
        )}
        {loadError && (
          <p
            role="alert"
            className="py-6 text-center text-sm"
            style={{ color: "var(--text-muted)" }}
          >
            {loadError}
          </p>
        )}
        {notes?.length === 0 && (
          <p className="py-6 text-center text-sm" style={{ color: "var(--text-muted)" }}>
            No notes yet. Generate some after your next session.
          </p>
        )}
        {notes?.map((note) => (
          <article
            key={note.id}
            className="rounded-2xl border p-4"
            style={{ backgroundColor: "var(--bg-card-inner)", borderColor: "var(--border-row)" }}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-semibold" style={{ color: "var(--text-heading)" }}>
                  {note.title}
                </h3>
                <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                  {noteDate(note.created_at)} · {note.mine ? "by you" : `by ${partnerName}`}
                  {note.source === "template" && " · basic summary"}
                </p>
              </div>
              {note.mine && (
                <button
                  type="button"
                  onClick={() => void remove(note.id)}
                  className="shrink-0 text-[11px] underline transition hover:opacity-80"
                  style={{ color: "var(--text-muted)" }}
                >
                  Delete
                </button>
              )}
            </div>
            <p
              className="mt-3 whitespace-pre-wrap text-sm leading-6"
              style={{ color: "var(--text-sub)" }}
            >
              {note.summary}
            </p>
            {note.topics.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {note.topics.map((t) => (
                  <span
                    key={t}
                    className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                    style={{ backgroundColor: "var(--bg-tag)", color: "var(--text-tag)" }}
                  >
                    {t}
                  </span>
                ))}
              </div>
            )}
            {note.action_items.length > 0 && (
              <div className="mt-4">
                <p
                  className="text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  Action items
                </p>
                <ul className="mt-1.5 space-y-1.5">
                  {note.action_items.map((a, i) => (
                    <li key={i} className="flex items-start gap-2 text-sm">
                      <span
                        className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: "var(--brand)" }}
                      />
                      <span className="flex-1" style={{ color: "var(--text-sub)" }}>
                        {a.task}
                      </span>
                      <span
                        className="shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{
                          backgroundColor: "var(--brand-soft-bg)",
                          color: "var(--brand-strong)",
                        }}
                      >
                        {ownerLabel(a.owner, note.mine, partnerName)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {note.next_session && (
              <div
                className="mt-4 rounded-xl border px-3 py-2"
                style={{ borderColor: "var(--brand-soft-border)" }}
              >
                <p
                  className="text-[11px] font-bold uppercase tracking-wider"
                  style={{ color: "var(--brand-strong)" }}
                >
                  Next session
                </p>
                <p className="mt-1 text-sm" style={{ color: "var(--text-sub)" }}>
                  {note.next_session}
                </p>
              </div>
            )}
          </article>
        ))}
      </div>
    </aside>
  );
}
