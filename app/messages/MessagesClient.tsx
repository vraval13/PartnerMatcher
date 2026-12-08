"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RealtimeChannel, User } from "@supabase/supabase-js";
import { PageLayout } from "@/app/components/PageLayout";
import { UserSafetyActions } from "@/app/components/UserSafetyActions";
import { createClient } from "@/lib/supabase/client";
import { NotesPanel } from "./NotesPanel";
import {
  MAX_MESSAGE_LENGTH,
  mergeMessages,
  normalizeMessage,
  type ChatMessage,
  type Conversation,
  type ThreadInfo,
} from "@/lib/chat/shared";

// ── helpers ──────────────────────────────────────────────────────────────────

/** A "call" message stays joinable for as long as its token would be valid. */
const CALL_JOIN_WINDOW_MS = 2 * 60 * 60 * 1000;
const TYPING_TIMEOUT_MS = 4000;

function initials(name: string | null) {
  const parts = (name ?? "Study partner").trim().split(/\s+/);
  return parts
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

function listTime(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (days < 7) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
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

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function Avatar({ name, size = 40 }: { name: string | null; size?: number }) {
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

// ── page ─────────────────────────────────────────────────────────────────────

type ThreadResponse = {
  connection: ThreadInfo;
  messages: ChatMessage[];
  has_more: boolean;
  me: string;
  partner_last_read_at: string | null;
};

export default function MessagesClient({
  user,
  initialConversationId,
  initialNotesOpen = false,
}: {
  user: User;
  initialConversationId: string | null;
  initialNotesOpen?: boolean;
}) {
  const router = useRouter();
  const [conversations, setConversations] = useState<Conversation[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(initialConversationId);
  const [filter, setFilter] = useState("");

  const loadConversations = useCallback(
    () =>
      api<{ conversations: Conversation[] }>("/api/v1/conversations").then(
        (data) => {
          setConversations(data.conversations);
          setListError(null);
        },
        (e: Error) => setListError(e.message)
      ),
    []
  );

  useEffect(() => {
    let cancelled = false;
    api<{ conversations: Conversation[] }>("/api/v1/conversations").then(
      (data) => {
        if (!cancelled) setConversations(data.conversations);
      },
      (e: Error) => {
        if (!cancelled) setListError(e.message);
      }
    );
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep the list's previews and unread counts live.
  useEffect(() => {
    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void loadConversations(), 250);
    };
    const channel = supabase
      .channel(`conversations:${user.id}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "connection_messages" },
        refresh
      )
      .subscribe();
    window.addEventListener("pm:messages-read", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pm:messages-read", refresh);
      void supabase.removeChannel(channel);
    };
  }, [user.id, loadConversations]);

  // Default to the most recent conversation.
  const activeId = selectedId ?? conversations?.[0]?.connection_id ?? null;

  const select = (id: string) => {
    setSelectedId(id);
    router.replace(`/messages?c=${id}`, { scroll: false });
  };

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!conversations) return [];
    if (!q) return conversations;
    return conversations.filter((c) =>
      `${c.partner_name ?? ""} ${c.session_topic ?? ""}`.toLowerCase().includes(q)
    );
  }, [conversations, filter]);

  // On phones the thread only shows once a conversation was picked (or linked).
  const showThread = selectedId !== null;
  const backToList = () => {
    setSelectedId(null);
    router.replace("/messages", { scroll: false });
  };

  const active = conversations?.find((c) => c.connection_id === activeId) ?? null;

  return (
    <PageLayout user={user}>
      {/* Phones show the list or the open thread; large screens show both. */}
      <div className="flex h-[calc(100dvh-3.5rem)] lg:h-screen">
        {/* ── Conversation list ── */}
        <section
          className={`${showThread ? "hidden" : "flex"} w-full shrink-0 flex-col border-r lg:flex lg:w-80`}
          style={{ borderColor: "var(--border-card)", backgroundColor: "var(--bg-card)" }}
          aria-label="Conversations"
        >
          <header className="px-5 pb-3 pt-6">
            <h1 className="text-xl font-bold" style={{ color: "var(--text-heading)" }}>
              Messages
            </h1>
            <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
              Chat with partners whose request was accepted.
            </p>
            <Link
              href="/messages/report-updates"
              className="mt-4 block rounded-xl border px-3 py-2 text-sm font-semibold hover:underline"
              style={{ borderColor: "var(--border-row)", color: "var(--brand-strong)" }}
            >
              Report updates
            </Link>
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Search partners or topics"
              aria-label="Search conversations"
              className="mt-4 w-full rounded-xl border px-3 py-2 text-sm outline-none focus:ring-2"
              style={{
                backgroundColor: "var(--bg-card-inner)",
                borderColor: "var(--border-row)",
                color: "var(--text-sub)",
              }}
            />
          </header>

          <div className="flex-1 overflow-y-auto px-2 pb-4">
            {conversations === null && !listError && (
              <div className="space-y-2 px-3 py-2" aria-busy="true">
                {[0, 1, 2].map((i) => (
                  <div
                    key={i}
                    className="h-16 animate-pulse rounded-xl"
                    style={{ backgroundColor: "var(--bg-row)" }}
                  />
                ))}
              </div>
            )}
            {listError && (
              <div className="px-3 py-4 text-sm" style={{ color: "var(--text-muted)" }}>
                {listError}{" "}
                <button
                  onClick={() => void loadConversations()}
                  className="font-semibold underline"
                  style={{ color: "var(--brand)" }}
                >
                  Retry
                </button>
              </div>
            )}
            {conversations?.length === 0 && (
              <div className="px-4 py-10 text-center">
                <p className="text-sm font-semibold" style={{ color: "var(--text-heading)" }}>
                  No conversations yet
                </p>
                <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
                  Once a partner accepts your request (or you accept theirs), you can chat here.
                </p>
                <Link
                  href="/partners"
                  className="mt-4 inline-block rounded-xl px-4 py-2 text-sm font-semibold"
                  style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
                >
                  Find study partners
                </Link>
              </div>
            )}
            <ul className="space-y-0.5">
              {visible.map((c) => {
                const selected = c.connection_id === activeId;
                const preview = c.last_message
                  ? `${c.last_message.sender_id === user.id ? "You: " : ""}${
                      c.last_message.kind === "call" ? "📹 " : ""
                    }${c.last_message.body}`
                  : c.session_topic
                    ? `Connected · ${c.session_topic}`
                    : "Say hello 👋";
                return (
                  <li key={c.connection_id}>
                    <button
                      onClick={() => select(c.connection_id)}
                      aria-current={selected ? "true" : undefined}
                      className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors"
                      style={{
                        backgroundColor: selected ? "var(--bg-hover)" : "transparent",
                      }}
                    >
                      <Avatar name={c.partner_name} size={42} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <p
                            className="truncate text-sm font-semibold"
                            style={{ color: "var(--text-heading)" }}
                          >
                            {c.partner_name ?? "Study partner"}
                          </p>
                          {(c.last_message?.created_at ?? c.connected_at) && (
                            <span
                              className="shrink-0 text-[11px]"
                              style={{
                                color: c.unread_count ? "var(--brand)" : "var(--text-footer)",
                              }}
                            >
                              {listTime(c.last_message?.created_at ?? c.connected_at!)}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2">
                          <p
                            className="flex-1 truncate text-xs"
                            style={{
                              color: c.unread_count ? "var(--text-sub)" : "var(--text-muted)",
                              fontWeight: c.unread_count ? 600 : 400,
                            }}
                          >
                            {preview}
                          </p>
                          {c.unread_count > 0 && (
                            <span
                              className="min-w-[20px] rounded-full px-1.5 py-0.5 text-center text-[11px] font-bold leading-none"
                              style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
                              aria-label={`${c.unread_count} unread`}
                            >
                              {c.unread_count > 99 ? "99+" : c.unread_count}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>

        {/* ── Thread ── */}
        <section
          className={`${showThread ? "flex" : "hidden"} relative min-w-0 flex-1 flex-col lg:flex`}
          aria-label="Conversation"
        >
          {activeId ? (
            <Thread
              key={activeId}
              connectionId={activeId}
              me={user.id}
              fallbackName={active?.partner_name ?? null}
              openNotes={initialNotesOpen && activeId === initialConversationId}
              onBack={backToList}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center p-8 text-center">
              <div>
                <div
                  className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl"
                  style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand)" }}
                >
                  <VideoIcon size={26} />
                </div>
                <p className="font-semibold" style={{ color: "var(--text-heading)" }}>
                  Select a conversation
                </p>
                <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
                  Chat in real time or jump into a video meeting with your partner.
                </p>
              </div>
            </div>
          )}
        </section>
      </div>
    </PageLayout>
  );
}

// ── thread ───────────────────────────────────────────────────────────────────

function Thread({
  connectionId,
  me,
  fallbackName,
  openNotes = false,
  onBack,
}: {
  connectionId: string;
  me: string;
  fallbackName: string | null;
  openNotes?: boolean;
  onBack?: () => void;
}) {
  const router = useRouter();
  const [notesOpen, setNotesOpen] = useState(openNotes);
  const closeNotes = useCallback(() => setNotesOpen(false), []);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [info, setInfo] = useState<ThreadInfo | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partnerReadAt, setPartnerReadAt] = useState<string | null>(null);
  const [partnerTyping, setPartnerTyping] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  // Re-evaluated every minute so old call cards lose their Join button.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setClock(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const lastTypingSent = useRef(0);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const partnerId = info?.partner_id ?? null;
  const partnerName = info?.partner_name ?? fallbackName ?? "Study partner";

  const markRead = useCallback(async () => {
    try {
      await fetch(`/api/v1/connections/${connectionId}/read`, { method: "POST" });
      window.dispatchEvent(new Event("pm:messages-read"));
    } catch {
      // Read receipts are best effort.
    }
  }, [connectionId]);

  // Initial load.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await api<ThreadResponse>(`/api/v1/connections/${connectionId}/messages`);
        if (cancelled) return;
        setInfo(data.connection);
        setMessages(data.messages);
        setHasMore(data.has_more);
        setPartnerReadAt(data.partner_last_read_at);
        setError(null);
        void markRead();
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connectionId, markRead]);

  // Realtime: new messages, partner read receipts, typing indicator.
  useEffect(() => {
    if (!partnerId) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`thread:${connectionId}`, { config: { broadcast: { self: false } } })
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "connection_messages",
          filter: `connection_id=eq.${connectionId}`,
        },
        (payload) => {
          const message = payload.new as ChatMessage;
          setMessages((list) => mergeMessages(list, [message]));
          if (message.sender_id !== me) {
            setPartnerTyping(false);
            if (document.visibilityState === "visible") void markRead();
          }
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "connection_reads",
          filter: `connection_id=eq.${connectionId}`,
        },
        (payload) => {
          const row = payload.new as { user_id?: string; last_read_at?: string };
          if (row.user_id === partnerId && row.last_read_at) setPartnerReadAt(row.last_read_at);
        }
      )
      .on("broadcast", { event: "typing" }, ({ payload }) => {
        if ((payload as { user_id?: string }).user_id !== partnerId) return;
        setPartnerTyping(true);
        clearTimeout(typingTimer.current);
        typingTimer.current = setTimeout(() => setPartnerTyping(false), TYPING_TIMEOUT_MS);
      })
      .subscribe();
    channelRef.current = channel;

    const onVisible = () => {
      if (document.visibilityState === "visible") void markRead();
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      clearTimeout(typingTimer.current);
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [connectionId, partnerId, me, markRead]);

  // Auto-scroll to the newest message unless the user scrolled up to read history.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages, partnerTyping]);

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
      const data = await api<ThreadResponse>(
        `/api/v1/connections/${connectionId}/messages?before=${before}`
      );
      stickToBottom.current = false;
      setMessages((list) => mergeMessages(list, data.messages));
      setHasMore(data.has_more);
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - prevHeight;
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoadingOlder(false);
    }
  };

  const notifyTyping = () => {
    const now = Date.now();
    if (now - lastTypingSent.current < 2000) return;
    lastTypingSent.current = now;
    void channelRef.current?.send({ type: "broadcast", event: "typing", payload: { user_id: me } });
  };

  const send = async () => {
    const body = normalizeMessage(draft);
    if (!body || sending) return;
    setSending(true);
    setSendError(null);
    try {
      const data = await api<{ message: ChatMessage }>(
        `/api/v1/connections/${connectionId}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body }),
        }
      );
      stickToBottom.current = true;
      setMessages((list) => mergeMessages(list, [data.message]));
      setDraft("");
      window.dispatchEvent(new Event("pm:messages-read"));
    } catch (e) {
      setSendError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  // Blocking or unblocking changes whether this thread accepts messages.
  const refreshInfo = async () => {
    try {
      const data = await api<ThreadResponse>(`/api/v1/connections/${connectionId}/messages`);
      setInfo(data.connection);
      setSendError(null);
    } catch {
      // The server still enforces the block; the next load shows the new state.
    }
  };

  const startCall = () => router.push(`/meet/${connectionId}?start=1`);
  const joinCall = () => router.push(`/meet/${connectionId}`);

  // The last message I sent that the partner has read → "Seen".
  const seenId = useMemo(() => {
    if (!partnerReadAt) return null;
    const mine = messages.filter((m) => m.sender_id === me);
    const last = mine[mine.length - 1];
    return last && last.created_at <= partnerReadAt ? last.id : null;
  }, [messages, me, partnerReadAt]);

  const canMessage = info?.can_message ?? false;
  const remaining = MAX_MESSAGE_LENGTH - draft.length;

  return (
    <>
      {/* Header */}
      <header
        className="flex items-center gap-2 border-b px-3 py-3 sm:gap-3 sm:px-6 sm:py-4"
        style={{ borderColor: "var(--border-card)", backgroundColor: "var(--bg-card)" }}
      >
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to conversations"
            className="-ml-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl lg:hidden"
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
          </button>
        )}
        <Avatar name={partnerName} size={40} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold" style={{ color: "var(--text-heading)" }}>
            {partnerName}
          </p>
          <p className="truncate text-xs" style={{ color: "var(--text-muted)" }}>
            {partnerTyping
              ? "typing…"
              : info?.session_topic
                ? `Study topic · ${info.session_topic}`
                : "Study partner"}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setNotesOpen((o) => !o)}
          aria-expanded={notesOpen}
          aria-label="AI session notes"
          className="flex shrink-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-sm font-semibold transition hover:opacity-80 sm:px-4"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-card)",
            color: "var(--text-sub)",
          }}
          title="AI session notes"
        >
          ✨<span className="hidden sm:inline">Notes</span>
        </button>
        {partnerId && (
          <button
            type="button"
            onClick={() => setSafetyOpen((o) => !o)}
            aria-expanded={safetyOpen}
            aria-label="Block or report"
            title="Block or report"
            className="flex shrink-0 items-center rounded-xl border px-2.5 py-2 text-sm font-semibold transition hover:opacity-80"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-card)",
              color: "var(--text-sub)",
            }}
          >
            ⋯
          </button>
        )}
        <button
          onClick={startCall}
          disabled={!canMessage}
          aria-label="Video call"
          className="flex shrink-0 items-center gap-2 rounded-xl px-2.5 py-2 text-sm font-semibold transition-opacity disabled:cursor-not-allowed disabled:opacity-50 sm:px-4"
          style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
          title={canMessage ? "Start a video meeting" : "Meetings aren't available here"}
        >
          <VideoIcon />
          <span className="hidden sm:inline">Video call</span>
        </button>
      </header>

      {safetyOpen && partnerId && (
        <div
          className="max-h-[60vh] overflow-y-auto border-b px-3 py-3 sm:px-6"
          style={{ borderColor: "var(--border-card)", backgroundColor: "var(--bg-card)" }}
        >
          <UserSafetyActions
            key={partnerId}
            userId={partnerId}
            name={partnerName}
            onChange={() => void refreshInfo()}
          />
        </div>
      )}

      {notesOpen && (
        <NotesPanel
          connectionId={connectionId}
          partnerName={partnerName}
          canGenerate={canMessage}
          onClose={closeNotes}
        />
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
            Loading conversation…
          </p>
        )}
        {error && (
          <p className="py-10 text-center text-sm" style={{ color: "var(--text-muted)" }}>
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
            <Avatar name={partnerName} size={64} />
            <p className="mt-4 font-semibold" style={{ color: "var(--text-heading)" }}>
              You and {partnerName} are connected
            </p>
            <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
              Say hello, plan your session, or start a video meeting.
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
              prev.sender_id === m.sender_id &&
              prev.kind === "text" &&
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
                {m.kind === "call" ? (
                  <CallCard
                    message={m}
                    mine={mine}
                    canJoin={
                      canMessage && clock - new Date(m.created_at).getTime() < CALL_JOIN_WINDOW_MS
                    }
                    onJoin={joinCall}
                  />
                ) : (
                  <div
                    className={`flex ${mine ? "justify-end" : "justify-start"} ${grouped ? "" : "mt-3"}`}
                  >
                    <div className="max-w-[85%] sm:max-w-[70%]">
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
                        {m.id === seenId && " · Seen"}
                      </p>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>

        {partnerTyping && (
          <div className="mt-3 flex justify-start" aria-label={`${partnerName} is typing`}>
            <div
              className="flex gap-1 rounded-2xl px-4 py-3"
              style={{ backgroundColor: "var(--bg-card)", border: "1px solid var(--border-card)" }}
            >
              {[0, 150, 300].map((delay) => (
                <span
                  key={delay}
                  className="h-1.5 w-1.5 animate-bounce rounded-full"
                  style={{ backgroundColor: "var(--text-muted)", animationDelay: `${delay}ms` }}
                />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Composer */}
      <footer
        className="border-t px-3 py-3 sm:px-6 sm:py-4"
        style={{ borderColor: "var(--border-card)", backgroundColor: "var(--bg-card)" }}
      >
        {info && !canMessage ? (
          <p className="text-center text-sm" style={{ color: "var(--text-muted)" }}>
            New messages are disabled for this conversation.
          </p>
        ) : (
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
                onChange={(e) => {
                  setDraft(e.target.value);
                  if (e.target.value) notifyTyping();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send();
                  }
                }}
                rows={1}
                maxLength={MAX_MESSAGE_LENGTH}
                disabled={!info}
                placeholder={`Message ${partnerName}…`}
                aria-label="Message"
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
              disabled={!normalizeMessage(draft) || sending || !info}
              className="mb-5 flex h-11 w-11 items-center justify-center rounded-xl transition-opacity disabled:opacity-40"
              style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
              aria-label="Send message"
            >
              <SendIcon />
            </button>
          </form>
        )}
      </footer>
    </>
  );
}

function CallCard({
  message,
  mine,
  canJoin,
  onJoin,
}: {
  message: ChatMessage;
  mine: boolean;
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
            {mine ? "You started a video meeting" : message.body}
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
