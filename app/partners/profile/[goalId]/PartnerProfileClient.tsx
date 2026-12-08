"use client";

import { useState } from "react";
import Link from "next/link";
import { UserSafetyActions } from "@/app/components/UserSafetyActions";
import { VerifiedBadge } from "@/app/components/VerifiedBadge";

type Partner = {
  id: string;
  user_id: string;
  display_name: string | null;
  institution: string | null;
  course_code: string | null;
  topic: string | null;
  assignment_id: string | null;
  category: string | null;
  subject_or_skill: string | null;
  proficiency_level: string | null;
  mode: string | null;
  location_preference: string;
  location: string | null;
  due_date: string | null;
};

const categoryLabel: Record<string, string> = {
  course: "Course study",
  assignment: "Assignment",
  exam_prep: "Exam prep",
  skill_practice: "Skill practice",
};

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div
      className="flex flex-col gap-0.5 rounded-xl px-4 py-3 sm:flex-row sm:items-center sm:gap-4"
      style={{ backgroundColor: "var(--bg-row)" }}
    >
      <span
        className="w-36 shrink-0 text-xs font-semibold uppercase tracking-wide"
        style={{ color: "var(--text-muted)" }}
      >
        {label}
      </span>
      <span className="text-sm font-medium" style={{ color: "var(--text-heading)" }}>
        {value}
      </span>
    </div>
  );
}

export default function PartnerProfileClient({
  partner,
  initiallyFavorited,
  initiallyBlocked = false,
  verifiedDomain = null,
}: {
  partner: Partner;
  initiallyFavorited: boolean;
  initiallyBlocked?: boolean;
  verifiedDomain?: string | null;
}) {
  const [isFavorite, setIsFavorite] = useState(initiallyFavorited);
  const [busy, setBusy] = useState(false);
  const [isBlocked, setIsBlocked] = useState(initiallyBlocked);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);

  async function toggleFavorite() {
    if (isFavorite && !window.confirm("Remove this student from your favorites?")) return;
    setBusy(true);
    setMessage("");
    setIsError(false);
    try {
      const response = await fetch("/api/v1/favorites", {
        method: isFavorite ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidate_goal_id: partner.id }),
      });
      const result = await response.json();
      if (!response.ok) {
        setIsError(true);
        setMessage(result.error ?? "Something went wrong. Please try again.");
      } else {
        setIsFavorite(!isFavorite);
        setMessage(result.message ?? "Favorites updated.");
      }
    } catch {
      setIsError(true);
      setMessage("Unable to update favorites. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const initials = (partner.display_name ?? "?")
    .split(" ")
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();

  const cat = partner.category ?? "course";

  return (
    <div className="px-4 py-8 sm:px-8 lg:px-10">
      {/* Breadcrumb */}
      <p
        className="text-xs font-semibold uppercase tracking-widest"
        style={{ color: "var(--text-muted)" }}
      >
        <Link href="/partners" className="hover:underline">
          Partners
        </Link>
        {" / "}
        <span>Profile</span>
      </p>

      <div className="mx-auto mt-6 max-w-2xl space-y-5">
        {/* Header card */}
        <section
          className="rounded-2xl border p-6"
          style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" }}
        >
          <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
            {/* Avatar */}
            <div
              className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full text-xl font-bold"
              style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand-strong)" }}
            >
              {initials}
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1
                  className="text-2xl font-bold sm:text-3xl"
                  style={{ color: "var(--text-heading)" }}
                >
                  {partner.display_name || "A student"}
                </h1>
                <span
                  className="rounded-full px-2.5 py-0.5 text-xs font-semibold"
                  style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand-strong)" }}
                >
                  {categoryLabel[cat] ?? cat}
                </span>
              </div>
              <VerifiedBadge domain={verifiedDomain} className="mt-2" />
            </div>
          </div>

          {/* Favorite button */}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={toggleFavorite}
              disabled={busy || isBlocked}
              className="rounded-xl px-5 py-2.5 text-sm font-semibold transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
              style={
                isFavorite
                  ? {
                      backgroundColor: "var(--bg-row)",
                      color: "var(--text-muted)",
                      border: "1px solid var(--border-card)",
                    }
                  : { backgroundColor: "var(--brand)", color: "var(--brand-fg)" }
              }
            >
              {busy
                ? "Please wait…"
                : isFavorite
                  ? "★ Remove from favorites"
                  : "☆ Add to favorites"}
            </button>
            <Link
              href="/partners"
              className="rounded-xl border px-5 py-2.5 text-sm font-semibold transition-colors"
              style={{ borderColor: "var(--border-card)", color: "var(--text-muted)" }}
            >
              ← Back to partners
            </Link>
          </div>

          {message && (
            <p
              role="status"
              className="mt-3 text-sm"
              style={{ color: isError ? "var(--color-red-600, #dc2626)" : "var(--brand-strong)" }}
            >
              {message}
            </p>
          )}

          {/* US-30 — block / report */}
          <div className="mt-5 border-t pt-4" style={{ borderColor: "var(--border-card)" }}>
            <UserSafetyActions
              userId={partner.user_id}
              name={partner.display_name || "this student"}
              initiallyBlocked={initiallyBlocked}
              onChange={(blocked) => {
                setIsBlocked(blocked);
                setMessage("");
                // Blocking also removes the favorite on the server.
                if (blocked) setIsFavorite(false);
              }}
            />
          </div>
        </section>

        {/* Goal details card */}
        <section
          className="rounded-2xl border p-6"
          style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" }}
        >
          <h2
            className="mb-4 text-sm font-semibold uppercase tracking-widest"
            style={{ color: "var(--text-muted)" }}
          >
            Goal details
          </h2>

          <div className="space-y-2">
            {partner.institution && <DetailRow label="Institution" value={partner.institution} />}

            {cat === "course" || cat === "assignment" ? (
              <>
                {partner.course_code && <DetailRow label="Course" value={partner.course_code} />}
                {partner.topic && <DetailRow label="Topic" value={partner.topic} />}
                {partner.assignment_id && (
                  <DetailRow label="Assignment" value={partner.assignment_id} />
                )}
              </>
            ) : (
              <>
                {partner.subject_or_skill && (
                  <DetailRow label="Learning goal" value={partner.subject_or_skill} />
                )}
                {partner.proficiency_level && (
                  <DetailRow label="Proficiency" value={partner.proficiency_level} />
                )}
              </>
            )}

            {partner.mode && <DetailRow label="Mode" value={partner.mode} />}

            <DetailRow label="Location pref." value={partner.location_preference} />

            {partner.location && <DetailRow label="Meeting location" value={partner.location} />}

            {partner.due_date && <DetailRow label="Due date" value={partner.due_date} />}
          </div>
        </section>
      </div>
    </div>
  );
}
