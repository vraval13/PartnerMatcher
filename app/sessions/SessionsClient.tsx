"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import {
  getSessionExperienceStatus,
  outcomeLabels,
  type OutcomeStatus,
  type SessionOutcome,
  type SessionPage,
  type StudySession,
} from "@/lib/sessions/types";

const panelStyle = { backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" };
const buttonClass = "rounded-xl border px-4 py-2 text-sm font-semibold disabled:opacity-50";
const confirmStyle = { backgroundColor: "var(--brand)", color: "var(--brand-fg)" };

async function readJson<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Unable to load study sessions.");
  return data;
}

function loadPage(cursor?: string | null, signal?: AbortSignal) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return readJson<SessionPage>(`/api/v1/me/sessions${query}`, { signal, cache: "no-store" });
}

function formatTime(start: string, end: string) {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).formatRange(new Date(start), new Date(end));
}

function SessionCard({
  session,
  onSaved,
  now,
}: {
  session: StudySession;
  onSaved: (session: StudySession) => void;
  now: number;
}) {
  const [answer, setAnswer] = useState<"yes" | "no" | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const hasEnded = session.can_report || session.my_outcome !== null;
  const experienceStatus = getSessionExperienceStatus(
    session.proposed_start,
    session.proposed_end,
    now
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !answer || session.my_outcome) return;
    setBusy(true);
    setError("");
    try {
      const result = await readJson<{ outcome: SessionOutcome; outcome_status: OutcomeStatus }>(
        `/api/v1/sessions/${session.id}/outcomes`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ happened: answer === "yes" }),
        }
      );
      onSaved({
        ...session,
        my_outcome: result.outcome,
        outcome_status: result.outcome_status,
        can_report: false,
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to save this result.");
    } finally {
      setBusy(false);
    }
  }

  const label =
    experienceStatus === "scheduled"
      ? "Scheduled"
      : experienceStatus === "active"
        ? "In progress"
        : outcomeLabels[session.outcome_status];

  return (
    <article className="rounded-2xl border p-5 sm:p-6" style={panelStyle}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="text-lg font-semibold">{session.topic || "Study session"}</h2>
        <p
          className="rounded-lg px-3 py-1 text-sm font-medium"
          style={{ background: "var(--bg-row)" }}
          role="status"
        >
          {label}
        </p>
      </div>
      <p className="mt-1 text-sm" style={{ color: "var(--text-sub)" }}>
        Participants: You and {session.partner_name || "your study partner"}
      </p>
      <p className="mt-1 text-sm" style={{ color: "var(--text-sub)" }}>
        {formatTime(session.proposed_start, session.proposed_end)}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {experienceStatus !== "ended" && (
          <Link
            href={`/meet/${session.connection_id}?start=1`}
            className={buttonClass}
            style={experienceStatus === "active" ? confirmStyle : panelStyle}
          >
            {experienceStatus === "active" ? "Join active session" : "Open meeting room"}
          </Link>
        )}
        <Link
          href={`/messages?c=${session.connection_id}`}
          className={buttonClass}
          style={panelStyle}
        >
          Open chat
        </Link>
        {experienceStatus === "ended" && (
          <Link
            href={`/messages?c=${session.connection_id}&notes=1`}
            className={buttonClass}
            style={panelStyle}
          >
            View session notes
          </Link>
        )}
      </div>
      {session.my_outcome && (
        <p className="mt-4 text-sm">
          Your report:{" "}
          {session.my_outcome.happened
            ? "The session took place."
            : "The session did not take place."}
          {session.outcome_status === "awaiting_other" && " Waiting for your partner to respond."}
        </p>
      )}
      {session.outcome_status === "needs_verification" && (
        <p className="mt-2 text-sm">The two reports disagree.</p>
      )}
      {session.can_report && (
        <form className="mt-4 space-y-3" onSubmit={submit}>
          <fieldset disabled={busy}>
            <legend className="text-sm font-medium">Did this session take place?</legend>
            <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
              {(["yes", "no"] as const).map((option) => (
                <label key={option} className="flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name={`outcome-${session.id}`}
                    value={option}
                    checked={answer === option}
                    onChange={() => setAnswer(option)}
                    required
                  />
                  {option === "yes" ? "Yes" : "No"}
                </label>
              ))}
            </div>
          </fieldset>
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            You can submit one report per session.
          </p>
          <button
            className={buttonClass}
            style={confirmStyle}
            type="submit"
            disabled={busy || !answer}
          >
            {busy ? "Saving…" : "Submit outcome"}
          </button>
        </form>
      )}
      {!hasEnded && (
        <p className="mt-4 text-sm" style={{ color: "var(--text-muted)" }}>
          You can report the outcome after the scheduled end time.
        </p>
      )}
      {error && (
        <p className="mt-3 text-sm text-red-600 dark:text-red-400" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

export default function SessionsClient() {
  const [page, setPage] = useState<SessionPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const controller = new AbortController();
    loadPage(null, controller.signal)
      .then(setPage)
      .catch((error: Error) => {
        if (!controller.signal.aborted) setError(error.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  async function refresh(cursor?: string | null) {
    setLoading(true);
    setError("");
    try {
      const next = await loadPage(cursor);
      setPage((previous) =>
        cursor && previous ? { ...next, sessions: [...previous.sessions, ...next.sessions] } : next
      );
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to load study sessions.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-4 py-8 sm:px-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">Study sessions</h1>
          <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>
            Review your accepted sessions and confirm what happened after each one.
          </p>
        </div>
        <button
          type="button"
          className={buttonClass}
          style={panelStyle}
          onClick={() => refresh()}
          disabled={loading}
        >
          Refresh
        </button>
      </header>
      {loading && <p role="status">Loading study sessions…</p>}
      {error && (
        <p role="alert" className="text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {page?.sessions.length === 0 && (
        <div className="rounded-2xl border p-6" style={panelStyle}>
          <p>Accepted requests with a scheduled time will appear here.</p>
          <Link href="/requests" className="mt-3 inline-block text-sm font-semibold underline">
            View requests
          </Link>
        </div>
      )}
      {page?.sessions.map((session) => (
        <SessionCard
          key={session.id}
          session={session}
          now={now}
          onSaved={(updated) => {
            setPage(
              (current) =>
                current && {
                  ...current,
                  sessions: current.sessions.map((item) =>
                    item.id === updated.id ? updated : item
                  ),
                }
            );
          }}
        />
      ))}
      {page?.next_cursor && (
        <button
          type="button"
          className={buttonClass}
          style={panelStyle}
          onClick={() => refresh(page.next_cursor)}
          disabled={loading}
        >
          Load more
        </button>
      )}
    </div>
  );
}
