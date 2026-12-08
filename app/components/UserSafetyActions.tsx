"use client";

/**
 * US-30 — Block / unblock and report controls for one student. Blocking and
 * reporting are independent: blocking restricts interaction immediately,
 * reporting only creates a record for an administrator.
 */
import { useEffect, useState } from "react";
import { MAX_REPORT_DESCRIPTION, REPORT_REASONS, type BlockedUser } from "@/lib/safety/shared";

type Result = { message?: string; error?: string };

async function send(url: string, method: string, body?: unknown): Promise<string> {
  const response = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = (await response.json().catch(() => ({}))) as Result;
  if (!response.ok) throw new Error(result.error ?? "Something went wrong. Please try again.");
  return result.message ?? "Done.";
}

const secondaryButton =
  "rounded-xl border px-4 py-2 text-sm font-semibold transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50";
const secondaryStyle = { borderColor: "var(--border-card)", color: "var(--text-muted)" };
const fieldStyle = {
  backgroundColor: "var(--bg-row)",
  borderColor: "var(--border-card)",
  color: "var(--text-heading)",
};

export function UserSafetyActions({
  userId,
  name,
  initiallyBlocked,
  onChange,
}: {
  userId: string;
  name: string;
  /** Omit when the page doesn't know yet; the block list is then fetched. */
  initiallyBlocked?: boolean;
  onChange?: (blocked: boolean, message: string) => void;
}) {
  const [blocked, setBlocked] = useState<boolean | null>(initiallyBlocked ?? null);
  const [busy, setBusy] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [reason, setReason] = useState("");
  const [description, setDescription] = useState("");
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);

  useEffect(() => {
    if (initiallyBlocked !== undefined) return;
    let cancelled = false;
    (async () => {
      let found = false;
      try {
        const response = await fetch("/api/v1/blocks");
        if (response.ok) {
          const data = (await response.json()) as { blocked: BlockedUser[] };
          found = data.blocked.some((user) => user.user_id === userId);
        }
      } catch {
        // Blocking twice is harmless, so fall back to offering "Block".
      }
      if (!cancelled) setBlocked(found);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, initiallyBlocked]);

  async function run(action: () => Promise<string>, done: (text: string) => void) {
    setBusy(true);
    setMessage("");
    setIsError(false);
    try {
      const text = await action();
      setMessage(text);
      done(text);
    } catch (error) {
      setIsError(true);
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function toggleBlock() {
    const question = blocked
      ? `Unblock ${name}? The usual connection and messaging rules will apply again.`
      : `Block ${name}? They won't be able to send you requests or messages. Pending requests between you are closed and upcoming sessions together are cancelled.`;
    if (!window.confirm(question)) return;
    void run(
      () =>
        blocked
          ? send(`/api/v1/blocks/${userId}`, "DELETE")
          : send("/api/v1/blocks", "POST", { user_id: userId }),
      (text) => {
        setBlocked(!blocked);
        onChange?.(!blocked, text);
      }
    );
  }

  function submitReport() {
    void run(
      () => send("/api/v1/reports", "POST", { user_id: userId, reason, description }),
      () => {
        setReporting(false);
        setReason("");
        setDescription("");
      }
    );
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={toggleBlock}
          disabled={busy || blocked === null}
          className={secondaryButton}
          style={secondaryStyle}
        >
          {blocked ? "Unblock" : "Block"}
        </button>
        <button
          type="button"
          onClick={() => {
            setReporting((open) => !open);
            setMessage("");
          }}
          aria-expanded={reporting}
          className={secondaryButton}
          style={secondaryStyle}
        >
          Report
        </button>
      </div>

      {reporting && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submitReport();
          }}
          className="mt-3 space-y-3"
        >
          <label className="block text-sm font-semibold" style={{ color: "var(--text-heading)" }}>
            Reason
            <select
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className="mt-1 block w-full rounded-xl border px-3 py-2 text-sm font-normal"
              style={fieldStyle}
            >
              <option value="">Choose a reason…</option>
              {REPORT_REASONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-semibold" style={{ color: "var(--text-heading)" }}>
            Description (optional)
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={MAX_REPORT_DESCRIPTION}
              rows={3}
              className="mt-1 block w-full rounded-xl border px-3 py-2 text-sm font-normal"
              style={fieldStyle}
            />
          </label>
          <p className="text-xs" style={{ color: "var(--text-muted)" }}>
            Only administrators can see your report. Recent chat messages between you and {name} are
            attached to it. Reporting doesn&apos;t block them.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={busy || !reason}
              className="rounded-xl px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"
              style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
            >
              {busy ? "Please wait…" : "Submit report"}
            </button>
            <button
              type="button"
              onClick={() => setReporting(false)}
              className={secondaryButton}
              style={secondaryStyle}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {message && (
        <p
          role={isError ? "alert" : "status"}
          className="mt-3 text-sm"
          style={{ color: isError ? "#dc2626" : "var(--brand-strong)" }}
        >
          {message}
        </p>
      )}
    </div>
  );
}
