"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { PageLayout } from "@/app/components/PageLayout";
import {
  DEFAULT_PREFERENCES,
  LEAD_MINUTE_CHOICES,
  isLeadMinutes,
  leadLabel,
  type NotificationPreferences,
} from "@/lib/reminders/shared";

/* -------------------------------------------------------------------------- */
/*  Types & data                                                              */
/* -------------------------------------------------------------------------- */

type Notification = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  metadata: {
    connection_id?: string;
    actor_id?: string;
    event?: string;
    // US-29 session reminders carry everything the reminder shows (AC 2).
    session_kind?: "partner" | "group";
    session_id?: string;
    group_id?: string;
    starts_at?: string;
    duration_minutes?: number;
    meeting_path?: string;
    details_path?: string;
  } | null;
  is_read: boolean;
  created_at: string;
};

type Tab = "all" | "unread";

async function fetchNotifications(): Promise<Notification[]> {
  const response = await fetch("/api/v1/notifications", { cache: "no-store" });
  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(result.error || "Could not load notifications.");
  }

  return result.notifications ?? [];
}

async function patchRead(id: string): Promise<boolean> {
  const response = await fetch(`/api/v1/notifications/${id}`, { method: "PATCH" });
  return response.ok;
}

/** US-29 AC 4 — read the student's own reminder preferences. */
async function fetchPreferences(): Promise<NotificationPreferences> {
  const response = await fetch("/api/v1/me/preferences", { cache: "no-store" });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Could not load reminder settings.");
  return result.preferences ?? DEFAULT_PREFERENCES;
}

/** US-29 AC 4 — save a patch; the server merges it onto the current row. */
async function patchPreferences(
  patch: Partial<NotificationPreferences>
): Promise<NotificationPreferences> {
  const response = await fetch("/api/v1/me/preferences", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Could not save reminder settings.");
  return result.preferences ?? DEFAULT_PREFERENCES;
}

/* -------------------------------------------------------------------------- */
/*  Presentation helpers                                                      */
/* -------------------------------------------------------------------------- */

type Kind = "request" | "accepted" | "rejected" | "cancelled" | "reminder" | "updated" | "other";

function kindOf(n: Notification): Kind {
  const event = n.metadata?.event ?? n.type;
  if (event === "connection_request") return "request";
  if (event === "connection_accepted") return "accepted";
  if (event === "connection_rejected") return "rejected";
  if (event === "connection_cancelled") return "cancelled";
  // US-29: reminders, and the notices that keep them honest (AC 1, AC 3).
  if (event === "session_reminder") return "reminder";
  if (event === "session_cancelled" || event === "group_meeting_cancelled") return "cancelled";
  if (
    event === "session_updated" ||
    event === "group_meeting_scheduled" ||
    event === "group_meeting_updated"
  ) {
    return "updated";
  }
  return "other";
}

const KIND_STYLE: Record<
  Kind,
  { accent: string; bg: string; icon: keyof typeof ICONS; label: string; cta: string }
> = {
  request: {
    accent: "var(--brand)",
    bg: "var(--brand-soft-bg)",
    icon: "inbox",
    label: "New request",
    cta: "Review request",
  },
  accepted: {
    accent: "#16a34a",
    bg: "rgba(22,163,74,0.1)",
    icon: "check",
    label: "Accepted",
    cta: "Open requests",
  },
  rejected: {
    accent: "#dc2626",
    bg: "rgba(220,38,38,0.1)",
    icon: "x",
    label: "Declined",
    cta: "Find other partners",
  },
  cancelled: {
    accent: "#64748b",
    bg: "rgba(100,116,139,0.1)",
    icon: "slash",
    label: "Cancelled",
    cta: "Open requests",
  },
  reminder: {
    accent: "var(--brand)",
    bg: "var(--brand-soft-bg)",
    icon: "clock",
    label: "Reminder",
    cta: "View session",
  },
  updated: {
    accent: "#ca8a04",
    bg: "rgba(202,138,4,0.1)",
    icon: "calendar",
    label: "Rescheduled",
    cta: "View session",
  },
  other: {
    accent: "#64748b",
    bg: "rgba(100,116,139,0.1)",
    icon: "bell",
    label: "Update",
    cta: "Open requests",
  },
};

/** Session notifications say where they belong; the rest fall back to requests. */
function ctaHref(kind: Kind, n: Notification) {
  if (n.metadata?.details_path) return n.metadata.details_path;
  if (kind === "rejected") return "/partners";
  return "/requests";
}

const ICONS = {
  bell: "M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0",
  inbox:
    "M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
  check: "M20 6 9 17l-5-5",
  x: "M18 6 6 18M6 6l12 12",
  slash: "M4.93 4.93l14.14 14.14M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
  refresh:
    "M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15",
  checks: "M18 6 7 17l-5-5M22 10l-7.5 7.5L13 16",
  arrow: "M5 12h14M12 5l7 7-7 7",
  clock: "M12 6v6l4 2M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
  calendar:
    "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  video:
    "M23 7l-7 5 7 5V7zM14 5H3a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z",
} as const;

function Icon({ name, size = 18 }: { name: keyof typeof ICONS; size?: number }) {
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
      <path d={ICONS[name]} />
    </svg>
  );
}

function startOfDay(ms: number) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function dayGroup(iso: string, now: number): string {
  const t = new Date(iso).getTime();
  const today = startOfDay(now);
  if (t >= today) return "Today";
  if (t >= today - 86_400_000) return "Yesterday";
  if (t >= today - 6 * 86_400_000) return "This week";
  return "Earlier";
}

function timeAgo(iso: string, now: number): string {
  const mins = Math.floor((now - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

const ghostStyle = {
  backgroundColor: "var(--bg-card)",
  borderColor: "var(--border-card)",
  color: "var(--text-sub)",
};

/* -------------------------------------------------------------------------- */
/*  Page                                                                      */
/* -------------------------------------------------------------------------- */

export function NotificationsClient({ user }: { user: User }) {
  const [notifications, setNotifications] = useState<Notification[] | null>(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [tab, setTab] = useState<Tab>("all");
  // Captured when data arrives (not during render) for relative times / grouping.
  const [now, setNow] = useState(0);

  useEffect(() => {
    let active = true;
    fetchNotifications()
      .then((data) => {
        if (!active) return;
        setNotifications(data);
        setNow(Date.now());
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Something went wrong.");
      });
    return () => {
      active = false;
    };
  }, []);

  async function refresh() {
    setRefreshing(true);
    setError("");
    try {
      setNotifications(await fetchNotifications());
      setNow(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setRefreshing(false);
    }
  }

  function setRead(ids: Set<string>) {
    setNotifications((current) =>
      (current ?? []).map((n) => (ids.has(n.id) ? { ...n, is_read: true } : n))
    );
  }

  async function markAsRead(id: string) {
    setRead(new Set([id])); // optimistic
    if (!(await patchRead(id))) {
      setNotifications((current) =>
        (current ?? []).map((n) => (n.id === id ? { ...n, is_read: false } : n))
      );
      setError("Could not mark that notification as read. Please try again.");
    }
  }

  async function markAllAsRead() {
    const unreadIds = (notifications ?? []).filter((n) => !n.is_read).map((n) => n.id);
    if (unreadIds.length === 0) return;
    setMarkingAll(true);
    setError("");
    const results = await Promise.all(unreadIds.map((id) => patchRead(id)));
    setRead(new Set(unreadIds.filter((_, i) => results[i])));
    if (results.some((ok) => !ok)) setError("Some notifications could not be marked as read.");
    setMarkingAll(false);
  }

  const unreadCount = useMemo(
    () => (notifications ?? []).filter((n) => !n.is_read).length,
    [notifications]
  );

  const groups = useMemo(() => {
    const visible = (notifications ?? []).filter((n) => tab === "all" || !n.is_read);
    const order = ["Today", "Yesterday", "This week", "Earlier"];
    const map = new Map<string, Notification[]>();
    for (const n of visible) {
      const g = dayGroup(n.created_at, now);
      map.set(g, [...(map.get(g) ?? []), n]);
    }
    return order.filter((g) => map.has(g)).map((g) => ({ label: g, items: map.get(g)! }));
  }, [notifications, tab, now]);

  const loading = notifications === null && !error;

  return (
    <PageLayout user={user}>
      <div className="px-4 py-6 sm:px-6 sm:py-8 lg:px-8 lg:py-10">
        <div className="mx-auto max-w-4xl">
          {/* ------------------------------ Header ------------------------------ */}
          <header className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <nav
                aria-label="Breadcrumb"
                className="flex items-center gap-2 text-xs font-medium"
                style={{ color: "var(--text-muted)" }}
              >
                <Link href="/dashboard" className="transition hover:opacity-80">
                  Dashboard
                </Link>
                <span aria-hidden="true">/</span>
                <span style={{ color: "var(--text-sub)" }}>Notifications</span>
              </nav>
              <h1
                className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl"
                style={{ color: "var(--text-heading)" }}
              >
                Notifications
              </h1>
              <p className="mt-2 max-w-xl text-sm leading-6" style={{ color: "var(--text-muted)" }}>
                Stay updated when students send, accept, decline or cancel study requests — and get
                reminded before your scheduled study sessions.
              </p>
            </div>

            <button
              type="button"
              onClick={refresh}
              disabled={refreshing}
              aria-label="Refresh notifications"
              title="Refresh"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition hover:opacity-80 disabled:opacity-50"
              style={ghostStyle}
            >
              <span className={refreshing ? "animate-spin" : ""}>
                <Icon name="refresh" size={17} />
              </span>
            </button>
          </header>

          {/* US-29 AC 4 — reminder preferences live with the notifications. */}
          <ReminderSettings />

          {/* ----------------------------- Toolbar ------------------------------ */}
          <div className="mb-6 mt-7 flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label="Filter notifications"
              className="flex w-fit gap-1 rounded-2xl border p-1"
              style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" }}
            >
              {(
                [
                  { key: "all", label: "All", badge: 0 },
                  { key: "unread", label: "Unread", badge: unreadCount },
                ] as const
              ).map(({ key, label, badge }) => {
                const isActive = tab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setTab(key)}
                    className="flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition sm:px-5"
                    style={{
                      backgroundColor: isActive ? "var(--brand)" : "transparent",
                      color: isActive ? "var(--brand-fg)" : "var(--text-sub)",
                    }}
                  >
                    {label}
                    {badge > 0 && (
                      <span
                        className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[11px] tabular-nums"
                        style={{
                          backgroundColor: isActive ? "rgba(255,255,255,0.3)" : "var(--brand)",
                          color: isActive ? "inherit" : "var(--brand-fg)",
                        }}
                      >
                        {badge > 9 ? "9+" : badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {unreadCount > 0 && (
              <button
                type="button"
                onClick={markAllAsRead}
                disabled={markingAll}
                className="flex items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-semibold transition hover:opacity-80 disabled:opacity-50"
                style={ghostStyle}
              >
                <Icon name="checks" size={16} />
                {markingAll ? "Marking…" : "Mark all as read"}
              </button>
            )}
          </div>

          {/* ------------------------------ Error ------------------------------- */}
          {error && (
            <div
              role="alert"
              className="mb-5 flex items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-sm"
              style={{
                backgroundColor: "rgba(220,38,38,0.08)",
                borderColor: "rgba(220,38,38,0.3)",
                color: "#b91c1c",
              }}
            >
              <span>{error}</span>
              <button
                type="button"
                onClick={refresh}
                className="shrink-0 font-semibold underline-offset-2 hover:underline"
              >
                Try again
              </button>
            </div>
          )}

          {/* ----------------------------- Content ------------------------------ */}
          {loading && <Skeleton />}

          {notifications !== null && groups.length === 0 && (
            <div
              className="rounded-2xl border px-6 py-12 text-center"
              style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" }}
            >
              <div
                className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl"
                style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand)" }}
              >
                <Icon name="bell" size={22} />
              </div>
              <h2 className="mt-4 text-base font-semibold" style={{ color: "var(--text-heading)" }}>
                {tab === "unread" && notifications.length > 0
                  ? "No unread notifications"
                  : "You're all caught up!"}
              </h2>
              <p className="mx-auto mt-1.5 max-w-sm text-sm" style={{ color: "var(--text-muted)" }}>
                {tab === "unread" && notifications.length > 0
                  ? "Switch to All to see earlier activity."
                  : "New connection activity will appear here."}
              </p>
              {tab === "unread" && notifications.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setTab("all")}
                  className="mt-5 rounded-xl border px-4 py-2 text-sm font-semibold transition hover:opacity-80"
                  style={ghostStyle}
                >
                  Show all
                </button>
              ) : (
                <Link
                  href="/partners"
                  className="mt-5 inline-flex rounded-xl px-4 py-2 text-sm font-semibold transition hover:opacity-90"
                  style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
                >
                  Find study partners
                </Link>
              )}
            </div>
          )}

          <div className="space-y-7">
            {groups.map((group) => (
              <section key={group.label} aria-label={group.label}>
                <h2
                  className="mb-3 text-xs font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  {group.label}
                </h2>
                <ul className="space-y-3">
                  {group.items.map((n) => (
                    <NotificationCard
                      key={n.id}
                      notification={n}
                      now={now}
                      onRead={() => markAsRead(n.id)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </div>
    </PageLayout>
  );
}

/* -------------------------------------------------------------------------- */
/*  Pieces                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * US-29 AC 4 — the switch that governs optional session reminders, plus how far
 * ahead they arrive. Turning it off silences reminders only; a session that is
 * moved or cancelled still notifies you, because that is not optional news.
 */
function ReminderSettings() {
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    fetchPreferences()
      .then((data) => active && setPrefs(data))
      .catch((err) => {
        if (!active) return;
        setFailed(true);
        setNote(err instanceof Error ? err.message : "Could not load reminder settings.");
      });
    return () => {
      active = false;
    };
  }, []);

  async function save(patch: Partial<NotificationPreferences>) {
    if (!prefs) return;
    const previous = prefs;
    setPrefs({ ...prefs, ...patch }); // optimistic
    setSaving(true);
    setFailed(false);
    try {
      const next = await patchPreferences(patch);
      setPrefs(next);
      setNote(
        next.session_reminders
          ? `Reminders on · ${leadLabel(next.reminder_lead_minutes)}.`
          : "Reminders off. You can turn them back on at any time."
      );
    } catch (err) {
      setPrefs(previous);
      setFailed(true);
      setNote(err instanceof Error ? err.message : "Could not save reminder settings.");
    } finally {
      setSaving(false);
    }
  }

  const on = prefs?.session_reminders ?? false;

  return (
    <section
      id="reminders"
      aria-label="Session reminders"
      className="mt-7 rounded-2xl border px-4 py-4 sm:px-5"
      style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" }}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 gap-3">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
            style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand)" }}
          >
            <Icon name="clock" size={18} />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold" style={{ color: "var(--text-heading)" }}>
              Session reminders
            </h2>
            <p className="mt-1 text-sm leading-6" style={{ color: "var(--text-muted)" }}>
              A heads-up before each scheduled session with your partners and study groups.
              Rescheduled and cancelled sessions always notify you.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {prefs && (
            <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                checked={on}
                disabled={saving}
                onChange={(event) => save({ session_reminders: event.target.checked })}
                className="h-4 w-4 cursor-pointer disabled:opacity-50"
                style={{ accentColor: "var(--brand)" }}
              />
              <span style={{ color: "var(--text-sub)" }}>{on ? "On" : "Off"}</span>
            </label>
          )}
        </div>
      </div>

      {prefs && (
        <div
          className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4"
          style={{ borderColor: "var(--border-card)" }}
        >
          <label
            htmlFor="reminder-lead"
            className="text-sm font-medium"
            style={{ color: "var(--text-sub)" }}
          >
            Remind me
          </label>
          <select
            id="reminder-lead"
            value={prefs.reminder_lead_minutes}
            disabled={saving || !on}
            onChange={(event) => {
              const value = Number(event.target.value);
              if (isLeadMinutes(value)) save({ reminder_lead_minutes: value });
            }}
            className="rounded-xl border px-3 py-2 text-sm font-semibold transition disabled:opacity-50"
            style={{
              backgroundColor: "var(--bg-page)",
              borderColor: "var(--border-card)",
              color: "var(--text-heading)",
            }}
          >
            {LEAD_MINUTE_CHOICES.map((minutes) => (
              <option key={minutes} value={minutes}>
                {leadLabel(minutes)}
              </option>
            ))}
          </select>
          {note && (
            <span
              role="status"
              className="text-sm"
              style={{ color: failed ? "#b91c1c" : "var(--text-muted)" }}
            >
              {saving ? "Saving…" : note}
            </span>
          )}
        </div>
      )}

      {!prefs && failed && (
        <p role="alert" className="mt-3 text-sm" style={{ color: "#b91c1c" }}>
          {note}
        </p>
      )}
    </section>
  );
}

function NotificationCard({
  notification: n,
  now,
  onRead,
}: {
  notification: Notification;
  now: number;
  onRead: () => void;
}) {
  const kind = kindOf(n);
  const style = KIND_STYLE[kind];
  const unread = !n.is_read;

  return (
    <li
      className="relative overflow-hidden rounded-2xl border p-4 pl-5 transition hover:shadow-md sm:p-5 sm:pl-6"
      style={{
        backgroundColor: unread ? "var(--bg-card)" : "var(--bg-card-inner, var(--bg-card))",
        borderColor: unread ? "var(--brand-soft-border)" : "var(--border-card)",
      }}
    >
      <span
        className="absolute inset-y-0 left-0 w-1"
        style={{ backgroundColor: style.accent, opacity: unread ? 1 : 0.35 }}
        aria-hidden="true"
      />

      <div className="flex items-start gap-3 sm:gap-4">
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
          style={{ backgroundColor: style.bg, color: style.accent }}
        >
          <Icon name={style.icon} size={18} />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3
              className={`text-sm sm:text-base ${unread ? "font-semibold" : "font-medium"}`}
              style={{ color: "var(--text-heading)" }}
            >
              {n.title}
            </h3>
            {unread && (
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: "var(--brand)" }}
                aria-label="Unread"
              />
            )}
          </div>

          {n.body && (
            <p className="mt-1 text-sm leading-6" style={{ color: "var(--text-muted)" }}>
              {n.body}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
            <span
              className="rounded-full px-2 py-0.5 font-semibold"
              style={{ backgroundColor: style.bg, color: style.accent }}
            >
              {style.label}
            </span>
            <time
              dateTime={n.created_at}
              title={new Date(n.created_at).toLocaleString()}
              style={{ color: "var(--text-muted)" }}
            >
              {now ? timeAgo(n.created_at, now) : ""}
            </time>

            {/* US-29 AC 2 — a reminder for an online session gets you in. */}
            {kind === "reminder" && n.metadata?.meeting_path && (
              <Link
                href={n.metadata.meeting_path}
                onClick={() => unread && onRead()}
                className="inline-flex items-center gap-1 font-semibold transition hover:opacity-80"
                style={{ color: "var(--brand)" }}
              >
                <Icon name="video" size={13} />
                Join the meeting
              </Link>
            )}

            <span className="ml-auto flex items-center gap-3">
              {unread && (
                <button
                  type="button"
                  onClick={onRead}
                  className="font-semibold transition hover:opacity-70"
                  style={{ color: "var(--text-sub)" }}
                >
                  Mark as read
                </button>
              )}
              <Link
                href={ctaHref(kind, n)}
                onClick={() => unread && onRead()}
                className="inline-flex items-center gap-1 font-semibold transition hover:opacity-80"
                style={{ color: "var(--brand)" }}
              >
                {style.cta}
                <Icon name="arrow" size={13} />
              </Link>
            </span>
          </div>
        </div>
      </div>
    </li>
  );
}

function Skeleton() {
  return (
    <div className="space-y-3" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="flex animate-pulse items-start gap-4 rounded-2xl border p-5"
          style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" }}
        >
          <div className="h-10 w-10 rounded-xl" style={{ backgroundColor: "var(--bg-hover)" }} />
          <div className="flex-1 space-y-2.5">
            <div className="h-4 w-1/3 rounded" style={{ backgroundColor: "var(--bg-hover)" }} />
            <div className="h-3 w-2/3 rounded" style={{ backgroundColor: "var(--bg-hover)" }} />
            <div className="h-3 w-1/4 rounded" style={{ backgroundColor: "var(--bg-hover)" }} />
          </div>
        </div>
      ))}
    </div>
  );
}
