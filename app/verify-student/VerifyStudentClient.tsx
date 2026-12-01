"use client";

import Link from "next/link";
import { useState } from "react";
import { VerifiedBadge } from "@/app/components/VerifiedBadge";

type Verified = { email: string; domain: string; institution: string; verified_at: string };

type State =
  | { kind: "ready" }
  | { kind: "busy" }
  | { kind: "done"; verified: Verified }
  | { kind: "error"; code: string; message: string };

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

const errorTitles: Record<string, string> = {
  VERIFICATION_TOKEN_EXPIRED: "This link has expired",
  VERIFICATION_EMAIL_IN_USE: "Email already in use",
};

function ShieldIcon({ check }: { check: boolean }) {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      {check && <path d="m9 12 2 2 4-4" />}
    </svg>
  );
}

export function VerifyStudentClient({ token }: { token: string }) {
  const wellFormed = TOKEN_SHAPE.test(token);
  const [state, setState] = useState<State>(
    wellFormed
      ? { kind: "ready" }
      : {
          kind: "error",
          code: "VERIFICATION_TOKEN_INVALID",
          message:
            "This verification link is incomplete or invalid. Copy the whole link from the email, or request a new one from your profile.",
        }
  );

  async function confirm() {
    setState({ kind: "busy" });
    try {
      const response = await fetch("/api/v1/verification/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.verified) setState({ kind: "done", verified: data.verified });
      else
        setState({
          kind: "error",
          code: data.code ?? "UNKNOWN",
          message: data.error ?? "We couldn't verify this link. Please try again.",
        });
    } catch {
      setState({ kind: "error", code: "NETWORK", message: "Network error. Please try again." });
    }
  }

  const done = state.kind === "done";
  const failed = state.kind === "error";

  return (
    <main
      className="flex min-h-screen items-center justify-center px-4 py-10"
      style={{ backgroundColor: "var(--bg-page)" }}
    >
      <section
        className="w-full max-w-md rounded-3xl border p-6 text-center shadow-sm sm:p-8"
        style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" }}
        aria-live="polite"
      >
        <Link
          href="/"
          className="text-sm font-bold tracking-tight"
          style={{ color: "var(--text-heading)" }}
        >
          PartnerMatcher
        </Link>

        <div
          className="mx-auto mt-6 flex h-14 w-14 items-center justify-center rounded-2xl"
          style={
            failed
              ? { backgroundColor: "rgba(239,68,68,.1)", color: "#dc2626" }
              : { backgroundColor: "var(--brand-soft-bg)", color: "var(--brand)" }
          }
        >
          <ShieldIcon check={done} />
        </div>

        {done ? (
          <>
            <h1 className="mt-5 text-xl font-bold" style={{ color: "var(--text-heading)" }}>
              You&apos;re a verified student
            </h1>
            <p className="mt-2 text-sm leading-6" style={{ color: "var(--text-muted)" }}>
              <strong style={{ color: "var(--text-sub)" }}>{state.verified.email}</strong> is
              confirmed for {state.verified.institution}. Other students will now see this badge
              next to your name.
            </p>
            <div className="mt-4 flex justify-center">
              <VerifiedBadge domain={state.verified.domain} />
            </div>
          </>
        ) : failed ? (
          <>
            <h1 className="mt-5 text-xl font-bold" style={{ color: "var(--text-heading)" }}>
              {errorTitles[state.code] ?? "We couldn't verify this link"}
            </h1>
            <p
              role="alert"
              className="mt-2 text-sm leading-6"
              style={{ color: "var(--text-muted)" }}
            >
              {state.message}
            </p>
          </>
        ) : (
          <>
            <h1 className="mt-5 text-xl font-bold" style={{ color: "var(--text-heading)" }}>
              Confirm your student email
            </h1>
            <p className="mt-2 text-sm leading-6" style={{ color: "var(--text-muted)" }}>
              Confirm to finish verifying your institutional email and add the verified student
              badge to your PartnerMatcher profile.
            </p>
            <button
              type="button"
              onClick={() => void confirm()}
              disabled={state.kind === "busy"}
              className="mt-6 inline-flex w-full items-center justify-center rounded-xl px-4 py-3 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
              style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
            >
              {state.kind === "busy" ? "Verifying…" : "Confirm verification"}
            </button>
          </>
        )}

        {(done || failed) && (
          <Link
            href="/profile"
            className="mt-6 inline-flex w-full items-center justify-center rounded-xl border px-4 py-3 text-sm font-semibold"
            style={{ borderColor: "var(--border-card)", color: "var(--text-heading)" }}
          >
            {done ? "Go to my profile" : "Request a new link from your profile"}
          </Link>
        )}
      </section>
    </main>
  );
}
