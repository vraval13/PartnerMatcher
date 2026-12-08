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

function formatStamp(value: string) {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(value)
  );
}

/** An ISO instant as the value a <input type="datetime-local"> expects. */
function toLocalInput(iso: string) {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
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
  const [moving, setMoving] = useState(false);
  const [start, setStart] = useState(() => toLocalInput(session.proposed_start));
  const [end, setEnd] = useState(() => toLocalInput(session.proposed_end));
  const cancelled = session.cancelled_at !== null;
  const experienceStatus = getSessionExperienceStatus(
    session.proposed_start,
    session.proposed_end,
    now
  );
  const hasEnded = experienceStatus === "ended";

  /** US-29 AC 3 — move the session; the partner is notified by the database. */
  async function move(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const proposed_start = new Date(start).toISOString();
      const proposed_end = new Date(end).toISOString();
      await readJson(`/api/v1/sessions/${session.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proposed_start, proposed_end }),
      });
      setMoving(false);
      onSaved({
        ...session,
        proposed_start,
        proposed_end,
        duration_minutes: Math.round(
          (Date.parse(proposed_end) - Date.parse(proposed_start)) / 60_000
        ),
        rescheduled_at: new Date().toISOString(),
        // The new start time earns a fresh reminder.
        reminder_sent_at: null,
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to move this session.");
    } finally {
      setBusy(false);
    }
  }

  /** US-29 AC 3 — cancelling also stops the session's reminders. */
  async function cancel() {
    if (busy || !window.confirm("Cancel this session? Your partner will be notified.")) return;
    setBusy(true);
    setError("");
    try {
      await readJson(`/api/v1/sessions/${session.id}`, { method: "DELETE" });
      onSaved({
        ...session,
        cancelled_at: new Date().toISOString(),
        can_report: false,
        can_cancel: false,
        can_reschedule: false,
        meeting_path: null,
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Unable to cancel this session.");
    } finally {
      setBusy(false);
    }
  }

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

  const label = cancelled
    ? "Cancelled"
    : experienceStatus === "scheduled"
      ? "Scheduled"
      : experienceStatus === "active"
        ? "In progress"
        : outcomeLabels[session.outcome_status];

  return (
    <article
      className="rounded-2xl border p-5 sm:p-6"
      style={{ ...panelStyle, opacity: cancelled ? 0.7 : 1 }}
    >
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
        {formatTime(session.proposed_start, session.proposed_end)} · {session.duration_minutes} min
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {!cancelled && session.meeting_path && (
          <Link
            href={`${session.meeting_path}?start=1`}
            className={buttonClass}
            style={experienceStatus === "active" ? confirmStyle : panelStyle}
          >
            {experienceStatus === "active" ? "Join active session" : "Open meeting room"}
          </Link>
        )}
        <Link href={`/messages?c=${session.request_id}`} className={buttonClass} style={panelStyle}>
          Open chat
        </Link>
        {experienceStatus === "ended" && (
          <Link
            href={`/messages?c=${session.request_id}&notes=1`}
            className={buttonClass}
            style={panelStyle}
          >
            View session notes
          </Link>
        )}
      </div>
      {/* US-29 AC 1/AC 2 — the reminder and the way into the meeting. */}
      {!cancelled && !hasEnded && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span style={{ color: "var(--text-muted)" }}>
            {session.reminder_sent_at
              ? `Reminder sent ${formatStamp(session.reminder_sent_at)}.`
              : "You'll be reminded before this session starts."}
          </span>
          <Link
            href="/notifications#reminders"
            className="underline"
            style={{ color: "var(--text-muted)" }}
          >
            Reminder settings
          </Link>
        </div>
      )}
      {/* US-31 — add to calendar. Available for upcoming and past non-cancelled sessions. */}
      {!cancelled && (
        <div className="mt-3">
          <a
            href={`/api/v1/sessions/${session.id}/calendar`}
            download={`session-${session.id}.ics`}
            className="inline-flex items-center gap-1.5 text-sm underline"
            style={{ color: "var(--text-muted)" }}
            aria-label="Download calendar event (.ics)"
          >
            📅 Add to calendar
          </a>
        </div>
      )}
      {cancelled && (
        <p className="mt-3 text-sm" style={{ color: "var(--text-muted)" }}>
          Cancelled {formatStamp(session.cancelled_at!)} · no reminders will be sent.
        </p>
      )}
      {/* US-31 AC 3 — even after cancellation, the student can download a
          CANCELLED event so their calendar app knows to remove or grey it. */}
      {cancelled && (
        <div className="mt-2">
          <a
            href={`/api/v1/sessions/${session.id}/calendar`}
            download={`session-${session.id}.ics`}
            className="inline-flex items-center gap-1.5 text-sm underline"
            style={{ color: "var(--text-muted)" }}
            aria-label="Download cancelled calendar event (.ics)"
          >
            📅 Update calendar event
          </a>
        </div>
      )}
      {session.rescheduled_at && !cancelled && (
        <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
          Rescheduled {formatStamp(session.rescheduled_at)}.
        </p>
      )}
      {/* US-29 AC 3 — move or cancel while the session is still ahead. */}
      {(session.can_reschedule || session.can_cancel) && (
        <div className="mt-4 flex flex-wrap gap-3">
          {session.can_reschedule && (
            <button
              type="button"
              className={buttonClass}
              style={panelStyle}
              onClick={() => setMoving((open) => !open)}
              disabled={busy}
              aria-expanded={moving}
            >
              {moving ? "Keep this time" : "Reschedule"}
            </button>
          )}
          {session.can_cancel && (
            <button
              type="button"
              className={buttonClass}
              style={panelStyle}
              onClick={cancel}
              disabled={busy}
            >
              Cancel session
            </button>
          )}
        </div>
      )}
      {moving && session.can_reschedule && (
        <form className="mt-4 space-y-3" onSubmit={move}>
          <fieldset disabled={busy} className="flex flex-wrap gap-4">
            <label className="text-sm">
              <span className="block font-medium">New start</span>
              <input
                type="datetime-local"
                className="mt-1 rounded-xl border px-3 py-2"
                style={panelStyle}
                value={start}
                onChange={(event) => setStart(event.target.value)}
                required
              />
            </label>
            <label className="text-sm">
              <span className="block font-medium">New end</span>
              <input
                type="datetime-local"
                className="mt-1 rounded-xl border px-3 py-2"
                style={panelStyle}
                value={end}
                onChange={(event) => setEnd(event.target.value)}
                required
              />
            </label>
          </fieldset>
          <button className={buttonClass} style={confirmStyle} type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save new time"}
          </button>
        </form>
      )}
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
      {!hasEnded && !cancelled && (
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
