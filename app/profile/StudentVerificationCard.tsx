"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { VerificationStatus } from "@/lib/verification/http";
import { VerifiedBadge } from "@/app/components/VerifiedBadge";

type Notice = { tone: "success" | "error" | "info"; text: string } | null;

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const formatTime = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

function requirementText(status: VerificationStatus) {
  const req = status.requirement;
  if (!req) return "";
  return req.kind === "institution"
    ? `Use your ${req.institution} email (${req.domains.map((d) => `@${d}`).join(" or ")}).`
    : "Use the student email issued by your institution (for example ending in .edu or .ac.uk).";
}

export function StudentVerificationCard({
  status,
  unavailable,
  onStatus,
}: {
  status: VerificationStatus | null;
  unavailable: boolean;
  onStatus: (next: VerificationStatus) => void;
}) {
  const [email, setEmail] = useState(status?.pending?.email ?? status?.suggested_email ?? "");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  // The resend cool-down that has already elapsed (set from a timer callback).
  const [elapsedCooldown, setElapsedCooldown] = useState<string | null>(null);

  const cooldownUntil = status?.resend_available_at ?? null;
  const coolingDown = Boolean(cooldownUntil && cooldownUntil !== elapsedCooldown);

  useEffect(() => {
    if (!cooldownUntil) return;
    const timer = window.setTimeout(
      () => setElapsedCooldown(cooldownUntil),
      Math.max(0, new Date(cooldownUntil).getTime() - Date.now())
    );
    return () => window.clearTimeout(timer);
  }, [cooldownUntil]);

  async function send(address: string) {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/v1/verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: address }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setNotice({ tone: "error", text: data.error ?? "Something went wrong. Please try again." });
        if (data.status) onStatus(data.status);
        return;
      }
      onStatus(data.status);
      setEditing(false);
      setNotice({ tone: data.delivery === "smtp" ? "success" : "info", text: data.message });
    } catch {
      setNotice({ tone: "error", text: "Network error. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void send(email);
  }

  const cardStyle = { backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" };

  const header = (
    <div className="flex items-start gap-3">
      <span
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
        style={{
          backgroundColor: status?.state === "verified" ? "var(--brand-soft-bg)" : "var(--bg-row)",
          color: status?.state === "verified" ? "var(--brand)" : "var(--text-sub)",
        }}
        aria-hidden="true"
      >
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          {status?.state === "verified" && <path d="m9 12 2 2 4-4" />}
        </svg>
      </span>
      <div className="min-w-0">
        <h3
          id="verification-heading"
          className="text-sm font-bold"
          style={{ color: "var(--text-heading)" }}
        >
          Student verification
        </h3>
        <p className="mt-0.5 text-xs leading-5" style={{ color: "var(--text-muted)" }}>
          Verify with your institutional email so other students know you&apos;re a real student.
        </p>
      </div>
    </div>
  );

  const noticeBox = notice && (
    <p
      role={notice.tone === "error" ? "alert" : "status"}
      className="mt-4 rounded-xl border px-3 py-2.5 text-xs leading-5"
      style={
        notice.tone === "error"
          ? {
              backgroundColor: "rgba(239,68,68,.08)",
              borderColor: "rgba(239,68,68,.3)",
              color: "#dc2626",
            }
          : notice.tone === "success"
            ? {
                backgroundColor: "var(--brand-soft-bg)",
                borderColor: "var(--brand-soft-border)",
                color: "var(--brand)",
              }
            : {
                backgroundColor: "var(--bg-row)",
                borderColor: "var(--border-card)",
                color: "var(--text-sub)",
              }
      }
    >
      {notice.text}
    </p>
  );

  if (unavailable || !status)
    return (
      <section
        className="rounded-2xl border p-5"
        style={cardStyle}
        aria-labelledby="verification-heading"
      >
        {header}
        <p className="mt-4 text-xs leading-5" style={{ color: "var(--text-muted)" }}>
          Verification isn&apos;t available right now. Please try again later.
        </p>
      </section>
    );

  const form = (
    <form onSubmit={submit} className="mt-4 space-y-3" noValidate>
      <label className="block text-xs font-semibold" style={{ color: "var(--text-sub)" }}>
        Institutional email
        <input
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          maxLength={254}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder={
            status.requirement?.kind === "institution"
              ? `netid@${status.requirement.domains[0]}`
              : "you@university.edu"
          }
          className="mt-1.5 w-full rounded-xl border px-3 py-2.5 text-sm outline-none transition focus:ring-4"
          style={{
            backgroundColor: "var(--bg-card-inner)",
            borderColor: "var(--border-card)",
            color: "var(--text-heading)",
          }}
        />
      </label>
      <p className="text-xs leading-5" style={{ color: "var(--text-muted)" }}>
        {requirementText(status)}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={busy || !email.trim() || coolingDown}
          className="inline-flex flex-1 items-center justify-center rounded-xl px-4 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50"
          style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
        >
          {busy ? "Sending…" : coolingDown ? "Wait a moment…" : "Send verification link"}
        </button>
        {editing && (
          <button
            type="button"
            onClick={() => {
              setEditing(false);
              setNotice(null);
            }}
            className="rounded-xl border px-4 py-2.5 text-sm font-semibold"
            style={{ borderColor: "var(--border-card)", color: "var(--text-sub)" }}
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );

  return (
    <section
      className="rounded-2xl border p-5"
      style={cardStyle}
      aria-labelledby="verification-heading"
    >
      {header}

      {!status.university ? (
        <p
          className="mt-4 rounded-xl px-3 py-2.5 text-xs leading-5"
          style={{ backgroundColor: "var(--bg-row)", color: "var(--text-sub)" }}
        >
          Add your university under <strong>Academic details</strong> and save your profile, then
          verify with your institutional email.
        </p>
      ) : status.state === "verified" && status.verified && !editing ? (
        <div className="mt-4 space-y-3">
          <VerifiedBadge domain={status.verified.domain} />
          <dl className="space-y-1.5 text-xs" style={{ color: "var(--text-muted)" }}>
            <div className="flex justify-between gap-3">
              <dt>Email</dt>
              <dd className="truncate font-medium" style={{ color: "var(--text-sub)" }}>
                {status.verified.email}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>Institution</dt>
              <dd className="truncate font-medium" style={{ color: "var(--text-sub)" }}>
                {status.verified.institution}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>Verified on</dt>
              <dd className="font-medium" style={{ color: "var(--text-sub)" }}>
                {formatDate(status.verified.verified_at)}
              </dd>
            </div>
          </dl>
          {status.pending && (
            <p className="text-xs leading-5" style={{ color: "var(--text-muted)" }}>
              A link to switch to <strong>{status.pending.email}</strong> is waiting in that inbox.
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              setEmail("");
              setEditing(true);
              setNotice(null);
            }}
            className="text-xs font-semibold hover:underline"
            style={{ color: "var(--brand)" }}
          >
            Use a different institutional email
          </button>
        </div>
      ) : status.state === "pending" && status.pending && !editing ? (
        <div className="mt-4 space-y-3">
          <p
            className="rounded-xl border px-3 py-2.5 text-xs leading-5"
            style={{
              backgroundColor: "var(--bg-row)",
              borderColor: "var(--border-card)",
              color: "var(--text-sub)",
            }}
          >
            Check your inbox at <strong className="break-all">{status.pending.email}</strong> and
            click the link to finish. It expires at {formatTime(status.pending.expires_at)}.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void send(status.pending!.email)}
              disabled={busy || coolingDown}
              className="inline-flex flex-1 items-center justify-center rounded-xl border px-4 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50"
              style={{ borderColor: "var(--border-card)", color: "var(--text-heading)" }}
            >
              {busy ? "Sending…" : coolingDown ? "Resend in a minute" : "Resend link"}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(true);
                setNotice(null);
              }}
              className="rounded-xl px-3 py-2.5 text-sm font-semibold hover:underline"
              style={{ color: "var(--brand)" }}
            >
              Change email
            </button>
          </div>
        </div>
      ) : (
        <>
          {status.previous_institution && !editing && (
            <p className="mt-4 text-xs leading-5" style={{ color: "var(--text-muted)" }}>
              Your earlier verification was for {status.previous_institution}. Verify again for{" "}
              {status.university}.
            </p>
          )}
          {form}
        </>
      )}

      {noticeBox}
    </section>
  );
}
