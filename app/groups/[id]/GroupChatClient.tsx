"use client";

/**
 * US-28 — group chat UI.
 *
 *   AC 1  Only members reach this component (the page refuses everyone else),
 *         and every request it makes is re-checked on the server.
 *   AC 2  Messages are posted through the API and arrive for every other
 *         member over Supabase Realtime, with no page refresh.
 *   AC 3  "Video call" opens the group's LiveKit room; the token is signed
 *         only for current members.
 *   AC 4  Leaving, or being removed by the owner, flips this screen into a
 *         read-only "access ended" state: the composer and the call button go
 *         away, and the server would refuse them anyway.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import { mergeMessages, normalizeMessage } from "@/lib/chat/shared";
import {
  MAX_GROUP_MESSAGE_LENGTH,
  type GroupMember,
  type GroupMessage,
  type GroupThreadInfo,
} from "@/lib/groups/shared";

// ── helpers ──────────────────────────────────────────────────────────────────

/** A "call" message stays joinable for as long as its token would be valid. */
const CALL_JOIN_WINDOW_MS = 2 * 60 * 60 * 1000;
/** How often the roster is re-checked, so a removed member finds out quickly. */
const ACCESS_POLL_MS = 30_000;

type ThreadResponse = {
  group: GroupThreadInfo;
  members: GroupMember[];
  messages: GroupMessage[];
  has_more: boolean;
  me: string;
  reads: { user_id: string; last_read_at: string }[];
};

type ApiError = Error & { code?: string };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (!res.ok) {
    const error: ApiError = new Error(data.error || "Something went wrong.");
    error.code = data.code;
    throw error;
  }
  return data;
}

function initials(name: string | null) {
  return (name ?? "Student")
    .trim()
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

function sameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function dayLabel(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return "Today";
  if (sameDay(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

function messageTime(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function Avatar({ name, size = 36 }: { name: string | null; size?: number }) {
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-full font-bold"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.36,
        backgroundColor: "var(--brand-soft-bg)",
        color: "var(--brand-strong)",
        border: "1px solid var(--brand-soft-border)",
      }}
      aria-hidden="true"
    >
      {initials(name)}
    </div>
  );
}

function VideoIcon({ size = 18 }: { size?: number }) {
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
      <path d="m22 8-6 4 6 4V8Z" />
      <rect x="2" y="6" width="14" height="12" rx="2" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M22 2 11 13" />
      <path d="m22 2-7 20-4-9-9-4 20-7Z" />
    </svg>
  );
}

// ── component ────────────────────────────────────────────────────────────────

export default function GroupChatClient({
  groupId,
  me,
  goalLabel,
  initialMembers,
  isOwner: initialIsOwner,
  capacity,
}: {
  groupId: string;
  me: string;
  goalLabel: string;
  initialMembers: GroupMember[];
  isOwner: boolean;
  capacity: number;
}) {
  const router = useRouter();
  const [members, setMembers] = useState<GroupMember[]>(initialMembers);
  const [isOwner, setIsOwner] = useState(initialIsOwner);
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [busyMember, setBusyMember] = useState<string | null>(null);
  // AC 4 — set the moment the server says membership is gone.
  const [revoked, setRevoked] = useState<string | null>(null);
  // Re-evaluated every minute so old call cards lose their Join button.
  const [clock, setClock] = useState(() => Date.now());

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const channelRef = useRef<RealtimeChannel | null>(null);

  const nameOf = useMemo(() => {
    const byId = new Map(members.map((m) => [m.user_id, m.display_name]));
    return (id: string | null) => (id ? (byId.get(id) ?? "A student") : "PartnerMatcher");
  }, [members]);

  useEffect(() => {
    const t = setInterval(() => setClock(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  /** One place that turns "membership is gone" into the read-only state. */
  const handleApiError = useCallback((e: ApiError) => {
    if (e.code === "NOT_GROUP_MEMBER" || e.code === "GROUP_NOT_FOUND") {
      setRevoked(e.message);
      return true;
    }
    return false;
  }, []);

  const markRead = useCallback(async () => {
    try {
      await fetch(`/api/v1/groups/${groupId}/read`, { method: "POST" });
    } catch {
      // Read markers are best effort.
    }
  }, [groupId]);

  // Initial load.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await api<ThreadResponse>(`/api/v1/groups/${groupId}/messages`);
        if (cancelled) return;
        setMembers(data.members);
        setIsOwner(data.group.is_owner);
        setMessages(data.messages);
        setHasMore(data.has_more);
        setError(null);
        void markRead();
      } catch (e) {
        if (cancelled) return;
        if (!handleApiError(e as ApiError)) setError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [groupId, markRead, handleApiError]);

  const refreshRoster = useCallback(async () => {
    try {
      const data = await api<{ members: GroupMember[]; group: GroupThreadInfo }>(
        `/api/v1/groups/${groupId}/members`
      );
      setMembers(data.members);
      setIsOwner(data.group.is_owner);
    } catch (e) {
      handleApiError(e as ApiError);
    }
  }, [groupId, handleApiError]);

  // AC 2 — new group messages arrive without a refresh. RLS means a student
  // who left or was removed receives nothing more on this channel.
  useEffect(() => {
    if (revoked) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`group-thread:${groupId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "group_messages",
          filter: `group_id=eq.${groupId}`,
        },
        (payload) => {
          const message = payload.new as GroupMessage;
          setMessages((list) => mergeMessages(list, [message]));
          // Joins, departures and removals all arrive as a "system" line.
          if (message.kind === "system") void refreshRoster();
          if (message.sender_id !== me && document.visibilityState === "visible") void markRead();
        }
      )
      .subscribe();
    channelRef.current = channel;

    const onVisible = () => {
      if (document.visibilityState === "visible") void markRead();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [groupId, me, markRead, refreshRoster, revoked]);

  // AC 4 — a removal happens on the server, so poll the roster: this screen
  // closes itself even if the member never types anything.
  useEffect(() => {
    if (revoked) return;
    const t = setInterval(() => void refreshRoster(), ACCESS_POLL_MS);
    return () => clearInterval(t);
  }, [refreshRoster, revoked]);

  // Auto-scroll to the newest message unless the user scrolled up to read history.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const loadOlder = async () => {
    if (!messages.length || loadingOlder) return;
    setLoadingOlder(true);
    const el = scrollRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    try {
      const before = encodeURIComponent(messages[0].created_at);
      const data = await api<ThreadResponse>(`/api/v1/groups/${groupId}/messages?before=${before}`);
      stickToBottom.current = false;
      setMessages((list) => mergeMessages(list, data.messages));
      setHasMore(data.has_more);
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - prevHeight;
      });
    } catch (e) {
      if (!handleApiError(e as ApiError)) setError((e as Error).message);
    } finally {
      setLoadingOlder(false);
    }
  };

  const send = async () => {
    const body = normalizeMessage(draft);
    if (!body || sending || revoked) return;
    setSending(true);
    setSendError(null);
    try {
      const data = await api<{ message: GroupMessage }>(`/api/v1/groups/${groupId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      });
      stickToBottom.current = true;
      setMessages((list) => mergeMessages(list, [data.message]));
      setDraft("");
    } catch (e) {
      if (!handleApiError(e as ApiError)) setSendError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const leave = async () => {
    if (!window.confirm("Leave this study group? You will lose access to its chat and video."))
      return;
    setBusyMember(me);
    try {
      const data = await api<{ message: string }>(`/api/v1/groups/${groupId}/leave`, {
        method: "POST",
      });
      setRevoked(data.message);
    } catch (e) {
      if (!handleApiError(e as ApiError)) setNotice((e as Error).message);
    } finally {
      setBusyMember(null);
    }
  };

  const removeMember = async (member: GroupMember) => {
    const label = member.display_name || "this student";
    if (!window.confirm(`Remove ${label}? Their access to this group's chat and video ends now.`))
      return;
    setBusyMember(member.user_id);
    setNotice(null);
    try {
      const data = await api<{ message: string }>(`/api/v1/groups/${groupId}/members`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: member.user_id }),
      });
      setNotice(data.message);
      await refreshRoster();
    } catch (e) {
      if (!handleApiError(e as ApiError)) setNotice((e as Error).message);
    } finally {
      setBusyMember(null);
    }
  };

  const startCall = () => router.push(`/groups/${groupId}/meet?start=1`);
  const joinCall = () => router.push(`/groups/${groupId}/meet`);

  const remaining = MAX_GROUP_MESSAGE_LENGTH - draft.length;
  const card = { backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" };

  // ── access ended (AC 4) ────────────────────────────────────────────────────
  if (revoked) {
    return (
      <div className="flex min-h-[70vh] items-center justify-center px-4 py-10 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold" style={{ color: "var(--text-heading)" }}>
            Group access ended
          </h1>
          <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>
            {revoked}
          </p>
          <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
            You can no longer read this group&apos;s chat or join its video meetings.
          </p>
          <Link
            href="/groups"
            className="mt-6 inline-block rounded-xl px-4 py-2 text-sm font-semibold"
            style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
          >
            Back to study groups
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] flex-col lg:h-screen">
      {/* Header */}
      <header
        className="flex items-center gap-2 border-b px-3 py-3 sm:gap-3 sm:px-6 sm:py-4"
        style={{ borderColor: "var(--border-card)", backgroundColor: "var(--bg-card)" }}
      >
        <Link
          href="/groups"
          aria-label="Back to study groups"
          className="-ml-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
          style={{ color: "var(--text-sub)" }}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m15 18-6-6 6-6" />
          </svg>
        </Link>
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold"
          style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand-strong)" }}
          aria-hidden="true"
        >
          {members.length}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold" style={{ color: "var(--text-heading)" }}>
            {goalLabel}
          </p>
          <p className="truncate text-xs" style={{ color: "var(--text-muted)" }}>
            {members.length} of {capacity} members ·{" "}
            {members
              .map((m) => (m.is_me ? "You" : m.display_name || "A student"))
              .slice(0, 3)
              .join(", ")}
            {members.length > 3 ? ` +${members.length - 3}` : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setRosterOpen((o) => !o)}
          aria-expanded={rosterOpen}
          className="flex shrink-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-sm font-semibold transition hover:opacity-80 sm:px-4"
          style={{ ...card, color: "var(--text-sub)" }}
          title="Group members"
        >
          👥<span className="hidden sm:inline">Members</span>
        </button>
        <button
          onClick={startCall}
          aria-label="Start a group video meeting"
          className="flex shrink-0 items-center gap-2 rounded-xl px-2.5 py-2 text-sm font-semibold transition-opacity sm:px-4"
          style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
          title="Start a group video meeting"
        >
          <VideoIcon />
          <span className="hidden sm:inline">Video call</span>
        </button>
      </header>

      {/* Members panel */}
      {rosterOpen && (
        <section
          className="border-b px-3 py-4 sm:px-6"
          style={{ borderColor: "var(--border-card)", backgroundColor: "var(--bg-card)" }}
          aria-label="Group members"
        >
          <div className="flex items-center justify-between gap-3">
            <h2
              className="text-xs font-semibold uppercase tracking-widest"
              style={{ color: "var(--text-muted)" }}
            >
              Members ({members.length}/{capacity})
            </h2>
            <button
              type="button"
              onClick={() => void leave()}
              disabled={busyMember === me}
              className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
              style={{ borderColor: "var(--border-card)", color: "var(--text-muted)" }}
            >
              {busyMember === me ? "Leaving…" : "Leave group"}
            </button>
          </div>
          {notice && (
            <p role="status" className="mt-3 text-sm" style={{ color: "var(--brand-strong)" }}>
              {notice}
            </p>
          )}
          <ul className="mt-3 space-y-2">
            {members.map((m) => (
              <li
                key={m.user_id}
                className="flex items-center gap-3 rounded-xl px-3 py-2"
                style={{ backgroundColor: "var(--bg-row)" }}
              >
                <Avatar name={m.display_name} size={32} />
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-sm font-medium"
                    style={{ color: "var(--text-heading)" }}
                  >
                    {m.display_name || "A student"}
                    {m.is_me && " (you)"}
                  </p>
                  <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                    {m.is_owner ? "Group owner · " : ""}joined {dayLabel(m.joined_at)}
                  </p>
                </div>
                {isOwner && !m.is_me && (
                  <button
                    type="button"
                    onClick={() => void removeMember(m)}
                    disabled={busyMember === m.user_id}
                    className="shrink-0 rounded-lg border px-2.5 py-1 text-xs font-semibold disabled:opacity-50"
                    style={{ borderColor: "var(--border-card)", color: "var(--text-muted)" }}
                  >
                    {busyMember === m.user_id ? "Removing…" : "Remove"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Messages */}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="flex-1 overflow-y-auto px-3 py-4 sm:px-6"
        style={{ backgroundColor: "var(--bg-page)" }}
        aria-live="polite"
      >
        {loading && (
          <p className="py-10 text-center text-sm" style={{ color: "var(--text-muted)" }}>
            Loading group chat…
          </p>
        )}
        {error && (
          <p role="alert" className="py-10 text-center text-sm" style={{ color: "#dc2626" }}>
            {error}
          </p>
        )}
        {!loading && !error && hasMore && (
          <div className="mb-4 text-center">
            <button
              onClick={() => void loadOlder()}
              disabled={loadingOlder}
              className="rounded-full border px-4 py-1.5 text-xs font-semibold"
              style={{
                borderColor: "var(--border-row)",
                color: "var(--text-muted)",
                backgroundColor: "var(--bg-card)",
              }}
            >
              {loadingOlder ? "Loading…" : "Load earlier messages"}
            </button>
          </div>
        )}
        {!loading && !error && messages.length === 0 && (
          <div className="py-16 text-center">
            <p className="font-semibold" style={{ color: "var(--text-heading)" }}>
              This is the start of your group chat
            </p>
            <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
              Say hello, plan the session, or start a group video meeting.
            </p>
          </div>
        )}

        <ol className="space-y-1">
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const newDay = !prev || !sameDay(new Date(prev.created_at), new Date(m.created_at));
            const mine = m.sender_id === me;
            const grouped =
              prev &&
              !newDay &&
              prev.kind === "text" &&
              m.kind === "text" &&
              prev.sender_id === m.sender_id &&
              new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60_000;
            return (
              <li key={m.id}>
                {newDay && (
                  <div className="my-4 flex items-center gap-3" role="separator">
                    <div className="h-px flex-1" style={{ backgroundColor: "var(--border-row)" }} />
                    <span
                      className="text-[11px] font-semibold uppercase tracking-wide"
                      style={{ color: "var(--text-footer)" }}
                    >
                      {dayLabel(m.created_at)}
                    </span>
                    <div className="h-px flex-1" style={{ backgroundColor: "var(--border-row)" }} />
                  </div>
                )}

                {m.kind === "system" ? (
                  <p
                    className="my-2 text-center text-[11px] font-medium"
                    style={{ color: "var(--text-footer)" }}
                  >
                    {m.body}
                  </p>
                ) : m.kind === "call" ? (
                  <CallCard
                    message={m}
                    mine={mine}
                    senderName={nameOf(m.sender_id)}
                    canJoin={clock - new Date(m.created_at).getTime() < CALL_JOIN_WINDOW_MS}
                    onJoin={joinCall}
                  />
                ) : (
                  <div
                    className={`flex ${mine ? "justify-end" : "justify-start"} ${grouped ? "" : "mt-3"}`}
                  >
                    <div className="flex max-w-[85%] items-end gap-2 sm:max-w-[70%]">
                      {!mine && (
                        <div className={grouped ? "w-7 shrink-0" : ""}>
                          {!grouped && <Avatar name={nameOf(m.sender_id)} size={28} />}
                        </div>
                      )}
                      <div className="min-w-0">
                        {!mine && !grouped && (
                          <p
                            className="mb-0.5 px-1 text-[11px] font-semibold"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {nameOf(m.sender_id)}
                          </p>
                        )}
                        <div
                          className="whitespace-pre-wrap break-words rounded-2xl px-4 py-2 text-sm leading-relaxed"
                          style={
                            mine
                              ? {
                                  backgroundColor: "var(--brand)",
                                  color: "var(--brand-fg)",
                                  borderBottomRightRadius: 6,
                                }
                              : {
                                  backgroundColor: "var(--bg-card)",
                                  color: "var(--text-sub)",
                                  border: "1px solid var(--border-card)",
                                  borderBottomLeftRadius: 6,
                                }
                          }
                        >
                          {m.body}
                        </div>
                        <p
                          className={`mt-0.5 px-1 text-[11px] ${mine ? "text-right" : ""}`}
                          style={{ color: "var(--text-footer)" }}
                        >
                          {messageTime(m.created_at)}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>

      {/* Composer */}
      <footer
        className="border-t px-3 py-3 sm:px-6 sm:py-4"
        style={{ borderColor: "var(--border-card)", backgroundColor: "var(--bg-card)" }}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="flex items-end gap-3"
        >
          <div className="flex-1">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={1}
              maxLength={MAX_GROUP_MESSAGE_LENGTH}
              placeholder="Message the group…"
              aria-label="Group message"
              className="max-h-40 min-h-[44px] w-full resize-none rounded-xl border px-4 py-2.5 text-sm outline-none focus:ring-2"
              style={
                {
                  backgroundColor: "var(--bg-card-inner)",
                  borderColor: "var(--border-row)",
                  color: "var(--text-sub)",
                  fieldSizing: "content",
                } as React.CSSProperties
              }
            />
            <div
              className="mt-1 flex justify-between px-1 text-[11px]"
              style={{ color: "var(--text-footer)" }}
            >
              <span role="alert" style={{ color: sendError ? "#dc2626" : undefined }}>
                {sendError ?? "Enter to send · Shift + Enter for a new line"}
              </span>
              {remaining < 200 && <span>{remaining}</span>}
            </div>
          </div>
          <button
            type="submit"
            disabled={!normalizeMessage(draft) || sending}
            className="mb-5 flex h-11 w-11 items-center justify-center rounded-xl transition-opacity disabled:opacity-40"
            style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
            aria-label="Send message to the group"
          >
            <SendIcon />
          </button>
        </form>
      </footer>
    </div>
  );
}

function CallCard({
  message,
  mine,
  senderName,
  canJoin,
  onJoin,
}: {
  message: GroupMessage;
  mine: boolean;
  senderName: string;
  canJoin: boolean;
  onJoin: () => void;
}) {
  return (
    <div className="my-3 flex justify-center">
      <div
        className="flex items-center gap-3 rounded-2xl border px-4 py-3"
        style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--brand-soft-border)" }}
      >
        <div
          className="flex h-9 w-9 items-center justify-center rounded-full"
          style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand)" }}
        >
          <VideoIcon />
        </div>
        <div>
          <p className="text-sm font-semibold" style={{ color: "var(--text-heading)" }}>
            {mine ? "You started a group video meeting" : `${senderName} started a group meeting`}
          </p>
          <p className="text-[11px]" style={{ color: "var(--text-footer)" }}>
            {messageTime(message.created_at)}
          </p>
        </div>
        {canJoin && (
          <button
            onClick={onJoin}
            className="ml-2 rounded-lg px-3 py-1.5 text-xs font-semibold"
            style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
          >
            {mine ? "Rejoin" : "Join"}
          </button>
        )}
      </div>
    </div>
  );
}
