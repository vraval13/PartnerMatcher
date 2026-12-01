"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { PageLayout } from "@/app/components/PageLayout";
import { useTheme } from "@/app/components/ThemeProvider";
import type { AvailabilitySlot } from "@/lib/availability/mapping";
import type { WeeklyAvailabilityInput } from "@/lib/availability/types";

export type AvailabilityGoal = {
  id: string;
  mode: "course" | "assignment";
  course_code: string;
  topic: string;
  assignment_id: string | null;
  timezone: string;
};

type FieldErrors = Partial<Record<keyof WeeklyAvailabilityInput | "slot", string>>;

type ApiErrorPayload = {
  error?: string;
  errors?: { field: keyof WeeklyAvailabilityInput | "slot"; message: string }[];
};

const weekdays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

const timezoneSuggestions = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Paris",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "UTC",
];

// ── shared styles (match /requests and /profile/courses) ─────────────────────

const btnBase =
  "inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50";

const ghostStyle = {
  backgroundColor: "var(--bg-card)",
  borderColor: "var(--border-card)",
  color: "var(--text-sub)",
} as const;

const cardStyle = {
  backgroundColor: "var(--bg-card)",
  borderColor: "var(--border-card)",
} as const;

const fieldClass =
  "mt-1.5 w-full rounded-xl border px-3 py-2.5 text-sm outline-none transition focus:border-[var(--brand)] focus:ring-4 focus:ring-[var(--brand-soft-bg)] disabled:opacity-60";

const fieldStyle = {
  backgroundColor: "var(--bg-card-inner)",
  borderColor: "var(--border-row)",
  color: "var(--text-sub)",
} as const;

// ── helpers ──────────────────────────────────────────────────────────────────

function emptyForm(timezone: string, dayOfWeek = 0): WeeklyAvailabilityInput {
  return { dayOfWeek, startTime: "09:00", endTime: "10:00", timezone };
}

function goalDetail(goal: AvailabilityGoal) {
  return (goal.mode === "assignment" ? goal.assignment_id : goal.topic) || "Learning goal";
}

function minutesOf(time: string) {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + (m || 0);
}

function formatTime(time: string) {
  const total = minutesOf(time);
  const h = Math.floor(total / 60);
  const m = total % 60;
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 || 12;
  return m ? `${hour}:${String(m).padStart(2, "0")} ${suffix}` : `${hour} ${suffix}`;
}

function formatDuration(minutes: number) {
  if (minutes <= 0) return "0m";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}

async function readPayload(
  response: Response
): Promise<ApiErrorPayload & { slot?: AvailabilitySlot }> {
  return (await response.json()) as ApiErrorPayload & { slot?: AvailabilitySlot };
}

function Icon({ d, size = 16 }: { d: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {d}
    </svg>
  );
}

const icons = {
  plus: <path d="M12 5v14M5 12h14" />,
  edit: (
    <>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </>
  ),
  trash: (
    <>
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2M19 6l-1 14H6L5 6" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M4.22 4.22l1.42 1.42m11.3 11.3 1.42 1.42M3 12h2m16 0h2M4.22 19.78l1.42-1.42m11.3-11.3 1.42-1.42" />
    </>
  ),
  moon: (
    <path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6.5 6.5 0 0 0 8.268 8.268c.344-.215.825-.003.803.401" />
  ),
};

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p className="mt-1 text-xs font-medium" style={{ color: "#dc2626" }}>
      {message}
    </p>
  );
}

// ── page ─────────────────────────────────────────────────────────────────────

export function AvailabilityClient({ user, goals }: { user: User; goals: AvailabilityGoal[] }) {
  const { theme, toggle } = useTheme();
  const [goalId, setGoalId] = useState(goals[0]?.id ?? "");
  const selectedGoal = useMemo(() => goals.find((goal) => goal.id === goalId), [goalId, goals]);
  const [slots, setSlots] = useState<AvailabilitySlot[]>([]);
  const [form, setForm] = useState<WeeklyAvailabilityInput>(
    emptyForm(goals[0]?.timezone ?? "America/New_York")
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(Boolean(goalId));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const interactionDisabled = loading || saving || deleting;

  async function loadSlots(selectedGoalId: string) {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(
        `/api/v1/matching-goals/${encodeURIComponent(selectedGoalId)}/availability`,
        { cache: "no-store" }
      );
      const payload = (await response.json()) as ApiErrorPayload & { slots?: AvailabilitySlot[] };
      if (!response.ok) throw new Error(payload.error ?? "Availability could not be loaded.");
      setSlots(payload.slots ?? []);
    } catch (loadError) {
      setSlots([]);
      setError(
        loadError instanceof Error ? loadError.message : "Availability could not be loaded."
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!goalId) return;
    let active = true;

    async function loadInitialSlots() {
      try {
        const response = await fetch(
          `/api/v1/matching-goals/${encodeURIComponent(goalId)}/availability`,
          { cache: "no-store" }
        );
        const payload = (await response.json()) as ApiErrorPayload & {
          slots?: AvailabilitySlot[];
        };
        if (!response.ok) throw new Error(payload.error ?? "Availability could not be loaded.");
        if (active) setSlots(payload.slots ?? []);
      } catch (loadError) {
        if (!active) return;
        setSlots([]);
        setError(
          loadError instanceof Error ? loadError.message : "Availability could not be loaded."
        );
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadInitialSlots();
    return () => {
      active = false;
    };
  }, [goalId]);

  function chooseGoal(nextGoalId: string) {
    if (nextGoalId === goalId) return;
    const nextGoal = goals.find((goal) => goal.id === nextGoalId);
    setGoalId(nextGoalId);
    setSlots([]);
    setEditingId(null);
    setDeleteId(null);
    setFieldErrors({});
    setMessage("");
    setError("");
    setLoading(Boolean(nextGoalId));
    setForm(emptyForm(nextGoal?.timezone ?? "America/New_York"));
  }

  function beginEdit(slot: AvailabilitySlot) {
    setEditingId(slot.id);
    setDeleteId(null);
    setFieldErrors({});
    setError("");
    setMessage("");
    setForm({
      dayOfWeek: slot.dayOfWeek,
      startTime: slot.startTime,
      endTime: slot.endTime,
      timezone: slot.timezone,
    });
  }

  function beginAdd(dayOfWeek: number) {
    setEditingId(null);
    setDeleteId(null);
    setFieldErrors({});
    setError("");
    setMessage("");
    setForm((current) => ({ ...current, dayOfWeek }));
  }

  function resetForm() {
    setEditingId(null);
    setFieldErrors({});
    setForm(emptyForm(selectedGoal?.timezone ?? "America/New_York"));
  }

  async function saveSlot(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!goalId || interactionDisabled) return;

    setSaving(true);
    setFieldErrors({});
    setMessage("");
    setError("");
    try {
      const endpoint = editingId
        ? `/api/v1/matching-goals/${encodeURIComponent(goalId)}/availability/${encodeURIComponent(editingId)}`
        : `/api/v1/matching-goals/${encodeURIComponent(goalId)}/availability`;
      const response = await fetch(endpoint, {
        method: editingId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const payload = await readPayload(response);
      if (!response.ok) {
        const nextErrors: FieldErrors = {};
        payload.errors?.forEach((item) => {
          nextErrors[item.field] = item.message;
        });
        setFieldErrors(nextErrors);
        throw new Error(payload.error ?? "Availability could not be saved.");
      }
      setMessage(editingId ? "Availability updated." : "Availability added.");
      resetForm();
      await loadSlots(goalId);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Availability could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  async function deleteSlot() {
    if (!goalId || !deleteId || interactionDisabled) return;
    setDeleting(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch(
        `/api/v1/matching-goals/${encodeURIComponent(goalId)}/availability/${encodeURIComponent(deleteId)}`,
        { method: "DELETE" }
      );
      const payload = (await response.json()) as ApiErrorPayload;
      if (!response.ok) throw new Error(payload.error ?? "Availability could not be deleted.");
      setDeleteId(null);
      if (editingId === deleteId) resetForm();
      setMessage("Availability deleted.");
      await loadSlots(goalId);
    } catch (deleteError) {
      setError(
        deleteError instanceof Error ? deleteError.message : "Availability could not be deleted."
      );
    } finally {
      setDeleting(false);
    }
  }

  // ── derived ──
  const byDay = useMemo(() => {
    const days: AvailabilitySlot[][] = weekdays.map(() => []);
    for (const slot of slots) days[slot.dayOfWeek]?.push(slot);
    for (const list of days) list.sort((a, b) => a.startTime.localeCompare(b.startTime));
    return days;
  }, [slots]);

  const totalMinutes = slots.reduce(
    (sum, s) => sum + Math.max(0, minutesOf(s.endTime) - minutesOf(s.startTime)),
    0
  );
  const daysCovered = byDay.filter((d) => d.length > 0).length;
  const formMinutes = minutesOf(form.endTime) - minutesOf(form.startTime);

  const tiles = [
    { label: "Weekly slots", value: String(slots.length), accent: "var(--brand)" },
    { label: "Hours / week", value: formatDuration(totalMinutes), accent: "#6366f1" },
    { label: "Days covered", value: `${daysCovered} / 7`, accent: "#16a34a" },
    {
      label: "Timezone",
      value: (selectedGoal?.timezone ?? "—").split("/").pop()!.replace(/_/g, " "),
      accent: "#f59e0b",
    },
  ];

  return (
    <PageLayout user={user}>
      <div className="px-4 py-6 sm:px-6 sm:py-8 lg:px-8 lg:py-10">
        <div className="mx-auto max-w-5xl">
          {/* ── Header ── */}
          <header className="flex items-start justify-between gap-4">
            <div>
              <nav
                aria-label="Breadcrumb"
                className="flex items-center gap-2 text-xs font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                <Link href="/dashboard" className="transition hover:opacity-80">
                  Dashboard
                </Link>
                <span aria-hidden="true">/</span>
                <span style={{ color: "var(--text-sub)" }}>Availability</span>
              </nav>
              <h1
                className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl"
                style={{ color: "var(--text-heading)" }}
              >
                Availability
              </h1>
              <p className="mt-2 max-w-xl text-sm leading-6" style={{ color: "var(--text-muted)" }}>
                Set the weekly times you can study for each learning goal. Partners are matched on
                overlapping slots, in each goal&apos;s timezone.
              </p>
            </div>
            <button
              type="button"
              onClick={toggle}
              aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
              title={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition hover:opacity-80"
              style={ghostStyle}
            >
              <Icon d={theme === "light" ? icons.sun : icons.moon} size={18} />
            </button>
          </header>

          {goals.length === 0 ? (
            <section className="mt-8 rounded-2xl border px-6 py-14 text-center" style={cardStyle}>
              <div
                className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl"
                style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand)" }}
              >
                <Icon d={icons.clock} size={24} />
              </div>
              <h2 className="mt-4 text-lg font-bold" style={{ color: "var(--text-heading)" }}>
                Create a learning goal first
              </h2>
              <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
                Availability is saved per course or assignment goal.
              </p>
              <Link
                href="/partners"
                className={`${btnBase} mt-5 px-5 py-2.5 text-sm shadow-sm hover:opacity-90`}
                style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
              >
                <Icon d={icons.plus} size={14} />
                Create a learning goal
              </Link>
            </section>
          ) : (
            <>
              {/* ── Goal picker ── */}
              <div role="tablist" aria-label="Learning goal" className="mt-7 flex flex-wrap gap-2">
                {goals.map((goal) => {
                  const active = goal.id === goalId;
                  return (
                    <button
                      key={goal.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => chooseGoal(goal.id)}
                      disabled={interactionDisabled && !active}
                      className="max-w-xs rounded-2xl border px-4 py-2.5 text-left transition hover:opacity-90 disabled:opacity-60"
                      style={{
                        backgroundColor: active ? "var(--brand-soft-bg)" : "var(--bg-card)",
                        borderColor: active ? "var(--brand-soft-border)" : "var(--border-card)",
                      }}
                    >
                      <p
                        className="text-xs font-bold uppercase tracking-wider"
                        style={{ color: active ? "var(--brand-strong)" : "var(--text-muted)" }}
                      >
                        {goal.course_code}
                        <span className="ml-1.5 font-semibold normal-case tracking-normal opacity-80">
                          · {goal.mode === "assignment" ? "Assignment" : "Course"}
                        </span>
                      </p>
                      <p
                        className="mt-0.5 truncate text-sm font-semibold"
                        style={{ color: "var(--text-heading)" }}
                      >
                        {goalDetail(goal)}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* ── Stat tiles ── */}
              <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {tiles.map(({ label, value, accent }) => (
                  <div
                    key={label}
                    className="relative overflow-hidden rounded-2xl border px-5 py-4"
                    style={cardStyle}
                  >
                    <span
                      className="absolute inset-y-0 left-0 w-1"
                      style={{ backgroundColor: accent }}
                      aria-hidden="true"
                    />
                    <p
                      className="text-[11px] font-semibold uppercase tracking-wider"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {label}
                    </p>
                    <p
                      className="mt-1 truncate text-2xl font-bold tabular-nums tracking-tight"
                      style={{ color: "var(--text-heading)" }}
                    >
                      {loading ? "—" : value}
                    </p>
                  </div>
                ))}
              </div>

              <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
                {/* ── Weekly schedule ── */}
                <section className="rounded-2xl border p-5 sm:p-6" style={cardStyle}>
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-lg font-bold" style={{ color: "var(--text-heading)" }}>
                        Weekly schedule
                      </h2>
                      <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
                        Click a slot to edit it, or + to add one on that day.
                      </p>
                    </div>
                    <span
                      className="rounded-full px-3 py-1 text-xs font-semibold"
                      style={{ backgroundColor: "var(--bg-tag)", color: "var(--text-tag)" }}
                    >
                      {slots.length} {slots.length === 1 ? "slot" : "slots"}
                    </span>
                  </div>

                  {loading ? (
                    <div
                      className="mt-5 space-y-2"
                      aria-busy="true"
                      aria-label="Loading availability"
                    >
                      {weekdays.map((day) => (
                        <div
                          key={day}
                          className="h-14 animate-pulse rounded-xl"
                          style={{ backgroundColor: "var(--bg-row)" }}
                        />
                      ))}
                    </div>
                  ) : (
                    <ul className="mt-5 divide-y" style={{ borderColor: "var(--border-row)" }}>
                      {weekdays.map((day, index) => {
                        const daySlots = byDay[index];
                        const isFormDay = form.dayOfWeek === index && !editingId;
                        return (
                          <li
                            key={day}
                            className="flex items-start gap-4 py-3"
                            style={{ borderColor: "var(--border-row)" }}
                          >
                            <div className="w-24 shrink-0 pt-1.5">
                              <p
                                className="text-sm font-semibold"
                                style={{ color: "var(--text-heading)" }}
                              >
                                {day}
                              </p>
                              <p className="text-[11px]" style={{ color: "var(--text-footer)" }}>
                                {daySlots.length
                                  ? formatDuration(
                                      daySlots.reduce(
                                        (sum, s) =>
                                          sum + minutesOf(s.endTime) - minutesOf(s.startTime),
                                        0
                                      )
                                    )
                                  : "Unavailable"}
                              </p>
                            </div>

                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                              {daySlots.map((slot) => {
                                const editing = editingId === slot.id;
                                const confirming = deleteId === slot.id;
                                if (confirming)
                                  return (
                                    <div
                                      key={slot.id}
                                      className="flex items-center gap-2 rounded-xl border px-3 py-1.5"
                                      style={{
                                        borderColor: "rgba(220,38,38,0.4)",
                                        backgroundColor: "rgba(220,38,38,0.06)",
                                      }}
                                    >
                                      <span
                                        className="text-xs font-semibold"
                                        style={{ color: "#b91c1c" }}
                                      >
                                        Delete {formatTime(slot.startTime)}?
                                      </span>
                                      <button
                                        type="button"
                                        onClick={deleteSlot}
                                        disabled={interactionDisabled}
                                        className={`${btnBase} px-2.5 py-1`}
                                        style={{ backgroundColor: "#dc2626", color: "#fff" }}
                                      >
                                        {deleting ? "Deleting…" : "Delete"}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setDeleteId(null)}
                                        disabled={interactionDisabled}
                                        className={`${btnBase} px-2.5 py-1`}
                                        style={{ color: "var(--text-sub)" }}
                                      >
                                        Keep
                                      </button>
                                    </div>
                                  );
                                return (
                                  <div
                                    key={slot.id}
                                    className="group flex items-center rounded-xl border transition"
                                    style={{
                                      backgroundColor: editing
                                        ? "var(--brand-soft-bg)"
                                        : "var(--bg-card-inner)",
                                      borderColor: editing
                                        ? "var(--brand)"
                                        : "var(--brand-soft-border)",
                                    }}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => beginEdit(slot)}
                                      disabled={interactionDisabled}
                                      className="flex items-center gap-1.5 py-1.5 pl-3 pr-1.5 text-xs font-semibold tabular-nums disabled:opacity-60"
                                      style={{ color: "var(--brand-strong)" }}
                                      title="Edit this slot"
                                    >
                                      <Icon d={icons.clock} size={13} />
                                      {formatTime(slot.startTime)} – {formatTime(slot.endTime)}
                                      {slot.timezone !== selectedGoal?.timezone && (
                                        <span
                                          className="font-medium"
                                          style={{ color: "var(--text-muted)" }}
                                        >
                                          · {slot.timezone}
                                        </span>
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setDeleteId(slot.id)}
                                      disabled={interactionDisabled}
                                      aria-label={`Delete ${day} ${formatTime(slot.startTime)} slot`}
                                      className="rounded-r-xl py-1.5 pl-1 pr-2.5 transition hover:text-red-500 disabled:opacity-60"
                                      style={{ color: "var(--text-muted)" }}
                                    >
                                      <Icon d={icons.trash} size={13} />
                                    </button>
                                  </div>
                                );
                              })}
                              <button
                                type="button"
                                onClick={() => beginAdd(index)}
                                disabled={interactionDisabled}
                                aria-label={`Add a slot on ${day}`}
                                title={`Add a slot on ${day}`}
                                className="flex h-8 w-8 items-center justify-center rounded-xl border border-dashed transition hover:opacity-80 disabled:opacity-50"
                                style={{
                                  borderColor: isFormDay
                                    ? "var(--brand)"
                                    : "var(--border-btn-outline)",
                                  color: isFormDay ? "var(--brand)" : "var(--text-muted)",
                                }}
                              >
                                <Icon d={icons.plus} size={14} />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                {/* ── Add / edit form ── */}
                <section
                  className="rounded-2xl border p-5 sm:p-6 lg:sticky lg:top-6"
                  style={{
                    ...cardStyle,
                    borderColor: editingId ? "var(--brand-soft-border)" : "var(--border-card)",
                  }}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className="flex h-9 w-9 items-center justify-center rounded-xl"
                      style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand)" }}
                    >
                      <Icon d={editingId ? icons.edit : icons.plus} size={17} />
                    </div>
                    <div>
                      <h2 className="text-base font-bold" style={{ color: "var(--text-heading)" }}>
                        {editingId ? "Edit time slot" : "Add a time slot"}
                      </h2>
                      <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                        {selectedGoal
                          ? `${selectedGoal.course_code} · ${goalDetail(selectedGoal)}`
                          : ""}
                      </p>
                    </div>
                  </div>

                  <form onSubmit={saveSlot} className="mt-5 space-y-4" noValidate>
                    <div>
                      <span
                        className="text-xs font-semibold"
                        style={{ color: "var(--text-sub)" }}
                        id="weekday-label"
                      >
                        Day
                      </span>
                      <div
                        role="radiogroup"
                        aria-labelledby="weekday-label"
                        className="mt-1.5 grid grid-cols-7 gap-1"
                      >
                        {weekdays.map((day, index) => {
                          const active = form.dayOfWeek === index;
                          return (
                            <button
                              key={day}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              aria-label={day}
                              onClick={() => setForm({ ...form, dayOfWeek: index })}
                              disabled={interactionDisabled}
                              className="rounded-lg border py-2 text-xs font-semibold transition disabled:opacity-60"
                              style={{
                                backgroundColor: active ? "var(--brand)" : "var(--bg-card-inner)",
                                borderColor: active ? "var(--brand)" : "var(--border-row)",
                                color: active ? "var(--brand-fg)" : "var(--text-sub)",
                              }}
                            >
                              {day.slice(0, 2)}
                            </button>
                          );
                        })}
                      </div>
                      <FieldError message={fieldErrors.dayOfWeek} />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor="start"
                          className="text-xs font-semibold"
                          style={{ color: "var(--text-sub)" }}
                        >
                          Start time
                        </label>
                        <input
                          id="start"
                          type="time"
                          value={form.startTime}
                          onChange={(event) => setForm({ ...form, startTime: event.target.value })}
                          className={fieldClass}
                          style={fieldStyle}
                          disabled={interactionDisabled}
                        />
                        <FieldError message={fieldErrors.startTime} />
                      </div>
                      <div>
                        <label
                          htmlFor="end"
                          className="text-xs font-semibold"
                          style={{ color: "var(--text-sub)" }}
                        >
                          End time
                        </label>
                        <input
                          id="end"
                          type="time"
                          value={form.endTime}
                          onChange={(event) => setForm({ ...form, endTime: event.target.value })}
                          className={fieldClass}
                          style={fieldStyle}
                          disabled={interactionDisabled}
                        />
                        <FieldError message={fieldErrors.endTime} />
                      </div>
                    </div>
                    <p className="-mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
                      {formMinutes > 0
                        ? `${weekdays[form.dayOfWeek]} · ${formatDuration(formMinutes)} session`
                        : "End time must be after start time."}
                    </p>

                    <div>
                      <label
                        htmlFor="timezone"
                        className="text-xs font-semibold"
                        style={{ color: "var(--text-sub)" }}
                      >
                        Timezone
                      </label>
                      <div className="relative">
                        <span
                          className="pointer-events-none absolute left-3 top-1/2 mt-[3px] -translate-y-1/2"
                          style={{ color: "var(--text-muted)" }}
                        >
                          <Icon d={icons.globe} size={15} />
                        </span>
                        <input
                          id="timezone"
                          list="timezone-options"
                          value={form.timezone}
                          onChange={(event) => setForm({ ...form, timezone: event.target.value })}
                          className={`${fieldClass} pl-9`}
                          style={fieldStyle}
                          disabled={interactionDisabled}
                          placeholder="America/New_York"
                        />
                      </div>
                      <datalist id="timezone-options">
                        {timezoneSuggestions.map((timezone) => (
                          <option key={timezone} value={timezone} />
                        ))}
                      </datalist>
                      <FieldError message={fieldErrors.timezone} />
                    </div>

                    <FieldError message={fieldErrors.slot} />
                    {error && (
                      <p
                        role="alert"
                        className="rounded-xl border px-3 py-2.5 text-sm"
                        style={{
                          backgroundColor: "rgba(220,38,38,0.06)",
                          borderColor: "rgba(220,38,38,0.3)",
                          color: "#dc2626",
                        }}
                      >
                        {error}
                      </p>
                    )}
                    {message && (
                      <p
                        role="status"
                        className="rounded-xl border px-3 py-2.5 text-sm font-medium"
                        style={{
                          backgroundColor: "var(--brand-soft-bg)",
                          borderColor: "var(--brand-soft-border)",
                          color: "var(--brand-strong)",
                        }}
                      >
                        {message}
                      </p>
                    )}

                    <div className="flex gap-2 pt-1">
                      <button
                        type="submit"
                        disabled={interactionDisabled}
                        className={`${btnBase} flex-1 py-2.5 text-sm shadow-sm hover:opacity-90`}
                        style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
                      >
                        {saving ? "Saving…" : editingId ? "Save changes" : "Add availability"}
                      </button>
                      {editingId && (
                        <button
                          type="button"
                          onClick={resetForm}
                          disabled={interactionDisabled}
                          className={`${btnBase} border py-2.5 text-sm`}
                          style={ghostStyle}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </form>
                </section>
              </div>
            </>
          )}
        </div>
      </div>
    </PageLayout>
  );
}
