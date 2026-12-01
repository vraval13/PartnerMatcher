"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { PageLayout } from "@/app/components/PageLayout";
import { useTheme } from "@/app/components/ThemeProvider";
import type { AgentEvent, ChatTurn } from "@/lib/agent/loop";
import type { Proposal } from "@/lib/agent/tools";

// ── types ────────────────────────────────────────────────────────────────────

type Step = {
  id: string;
  name: string;
  kind: string;
  status: "running" | "ok" | "error";
  summary?: string;
  ms?: number;
};
type ProposalState = {
  id: string;
  proposal: Proposal;
  text: string;
  status: "pending" | "sending" | "sent" | "dismissed" | "error";
  error?: string;
};
type UserTurn = { id: string; role: "user"; text: string };
type AgentTurn = {
  id: string;
  role: "assistant";
  thoughts: string[];
  steps: Step[];
  proposals: ProposalState[];
  final?: string;
  error?: string;
  running: boolean;
};
type Turn = UserTurn | AgentTurn;

// ── constants ────────────────────────────────────────────────────────────────

const TOOL_LABELS: Record<string, string> = {
  list_my_goals: "Read your learning goals",
  find_matches: "Searched and ranked partners",
  draft_request: "Drafted a request with Smart Connect",
  list_my_connections: "Checked your requests and partners",
  get_session_notes: "Read past session notes",
  propose_connection_request: "Prepared a partner request",
  propose_message: "Prepared a chat message",
};

const SUGGESTIONS = [
  "Find me the best study partner for my course goal and suggest a time this week",
  "Do I have any requests waiting for me? Summarise them",
  "Plan my next session with my partner based on our past notes",
  "Who matches my availability best? Draft a request but don't send it yet",
];

const HOW_IT_WORKS = [
  { title: "Plans", text: "Breaks your request into steps." },
  { title: "Uses the app's tools", text: "Goals, matching, Smart Connect, requests, notes." },
  { title: "You approve", text: "Nothing is sent without your click." },
];

const btnBase =
  "inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50";
const ghostStyle = {
  backgroundColor: "var(--bg-card)",
  borderColor: "var(--border-card)",
  color: "var(--text-sub)",
} as const;
const cardStyle = { backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" } as const;

let idCounter = 0;
const nextId = (prefix: string) => `${prefix}-${++idCounter}`;

function formatWindow(start: string, end: string) {
  const s = new Date(start);
  const e = new Date(end);
  const day = s.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const t = (d: Date) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${day}, ${t(s)} – ${t(e)}`;
}

/** Text-only history for the next request: what was said and what was approved. */
function historyOf(turns: Turn[]): ChatTurn[] {
  const out: ChatTurn[] = [];
  for (const turn of turns) {
    if (turn.role === "user") out.push({ role: "user", text: turn.text });
    else if (turn.final) {
      const outcomes = turn.proposals
        .filter((p) => p.status === "sent" || p.status === "dismissed")
        .map(
          (p) =>
            `(The student ${p.status === "sent" ? "approved and sent" : "dismissed"} the ${p.proposal.type === "message" ? "message" : "request"} to ${p.proposal.partner_name}.)`
        );
      out.push({ role: "assistant", text: [turn.final, ...outcomes].join("\n") });
    }
  }
  return out.slice(-12);
}

function reduce(turn: AgentTurn, event: AgentEvent): AgentTurn {
  switch (event.type) {
    case "thought":
      return { ...turn, thoughts: [...turn.thoughts, event.text] };
    case "tool_call":
      return {
        ...turn,
        steps: [
          ...turn.steps,
          { id: event.id, name: event.name, kind: event.kind, status: "running" },
        ],
      };
    case "tool_result":
      return {
        ...turn,
        steps: turn.steps.map((s) =>
          s.id === event.id && s.status === "running"
            ? { ...s, status: event.ok ? "ok" : "error", summary: event.summary, ms: event.ms }
            : s
        ),
      };
    case "proposal":
      return {
        ...turn,
        proposals: [
          ...turn.proposals,
          {
            id: event.id,
            proposal: event.proposal,
            text:
              event.proposal.type === "message"
                ? event.proposal.body
                : event.proposal.payload.message,
            status: "pending",
          },
        ],
      };
    case "final":
      return { ...turn, final: event.text, running: false };
    case "error":
      return { ...turn, error: event.message, running: false };
  }
}

// ── icons ────────────────────────────────────────────────────────────────────

function Icon({ children, size = 16 }: { children: ReactNode; size?: number }) {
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
      {children}
    </svg>
  );
}
const SparkIcon = ({ size = 16 }: { size?: number }) => (
  <Icon size={size}>
    <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
    <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" />
  </Icon>
);
const SendIcon = () => (
  <Icon size={16}>
    <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z" />
  </Icon>
);

// ── page ─────────────────────────────────────────────────────────────────────

export default function AssistantClient({
  user,
  aiConfigured,
}: {
  user: User;
  aiConfigured: boolean;
}) {
  const { theme, toggle } = useTheme();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [running, setRunning] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const updateAgent = (id: string, change: (t: AgentTurn) => AgentTurn) =>
    setTurns((prev) => prev.map((t) => (t.id === id && t.role === "assistant" ? change(t) : t)));

  async function ask(text: string) {
    const message = text.trim();
    if (!message || running) return;
    const history = historyOf(turns);
    const agentId = nextId("agent");
    setTurns((prev) => [
      ...prev,
      { id: nextId("user"), role: "user", text: message },
      { id: agentId, role: "assistant", thoughts: [], steps: [], proposals: [], running: true },
    ]);
    setInput("");
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch("/api/v1/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          history,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Study Buddy is unavailable right now.");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line) as AgentEvent;
          if (event.type === "final" || event.type === "error") finished = true;
          updateAgent(agentId, (t) => reduce(t, event));
        }
      }
      if (!finished)
        updateAgent(agentId, (t) => ({
          ...t,
          running: false,
          error: "The connection closed before Study Buddy finished.",
        }));
    } catch (e) {
      const aborted = (e as Error).name === "AbortError";
      updateAgent(agentId, (t) => ({
        ...t,
        running: false,
        error: aborted ? undefined : (e as Error).message,
        final: aborted ? (t.final ?? "Stopped.") : t.final,
      }));
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  }

  function setProposal(agentId: string, proposalId: string, change: Partial<ProposalState>) {
    updateAgent(agentId, (t) => ({
      ...t,
      proposals: t.proposals.map((p) => (p.id === proposalId ? { ...p, ...change } : p)),
    }));
  }

  async function approve(agentId: string, p: ProposalState) {
    setProposal(agentId, p.id, { status: "sending", error: undefined });
    try {
      const res =
        p.proposal.type === "message"
          ? await fetch(`/api/v1/connections/${p.proposal.connection_id}/messages`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ body: p.text }),
            })
          : await fetch("/api/v1/connections", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ...p.proposal.payload, message: p.text }),
            });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Sending failed.");
      }
      setProposal(agentId, p.id, { status: "sent" });
    } catch (e) {
      setProposal(agentId, p.id, { status: "error", error: (e as Error).message });
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(input);
  };

  return (
    <PageLayout user={user}>
      <div className="flex min-h-[calc(100dvh-3.5rem)] flex-col px-4 pt-6 sm:px-6 sm:pt-8 lg:min-h-screen lg:px-8 lg:pt-10">
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col">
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
                <span style={{ color: "var(--text-sub)" }}>Study Buddy</span>
              </nav>
              <h1
                className="mt-3 flex items-center gap-2.5 text-2xl font-bold tracking-tight sm:text-3xl"
                style={{ color: "var(--text-heading)" }}
              >
                Study Buddy
                <span
                  className="rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider"
                  style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand-strong)" }}
                >
                  AI agent
                </span>
              </h1>
              <p className="mt-2 max-w-xl text-sm leading-6" style={{ color: "var(--text-muted)" }}>
                Tell it what you want done. It plans the steps, uses PartnerMatcher&apos;s tools,
                and asks for your approval before anything is sent.
              </p>
            </div>
            <div className="flex gap-2">
              {turns.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    abortRef.current?.abort();
                    setTurns([]);
                  }}
                  className={`${btnBase} h-10 border`}
                  style={ghostStyle}
                >
                  New chat
                </button>
              )}
              <button
                type="button"
                onClick={toggle}
                aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition hover:opacity-80"
                style={ghostStyle}
              >
                <Icon size={18}>
                  {theme === "light" ? (
                    <>
                      <circle cx="12" cy="12" r="4" />
                      <path d="M12 3v2M12 19v2M4.22 4.22l1.42 1.42m11.3 11.3 1.42 1.42M3 12h2m16 0h2M4.22 19.78l1.42-1.42m11.3-11.3 1.42-1.42" />
                    </>
                  ) : (
                    <path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6.5 6.5 0 0 0 8.268 8.268c.344-.215.825-.003.803.401" />
                  )}
                </Icon>
              </button>
            </div>
          </header>

          {!aiConfigured && (
            <p
              role="alert"
              className="mt-6 rounded-xl border px-4 py-3 text-sm"
              style={{
                backgroundColor: "rgba(245,158,11,0.08)",
                borderColor: "rgba(245,158,11,0.35)",
                color: "var(--text-sub)",
              }}
            >
              Study Buddy needs <code>GEMINI_API_KEY</code> on the server. Ask your administrator to
              set it.
            </p>
          )}

          {/* ── Conversation ── */}
          <div className="mt-6 flex-1 space-y-5 pb-6">
            {turns.length === 0 && (
              <section className="rounded-2xl border p-6" style={cardStyle}>
                <div className="flex items-center gap-3">
                  <div
                    className="flex h-11 w-11 items-center justify-center rounded-2xl"
                    style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand)" }}
                  >
                    <SparkIcon size={22} />
                  </div>
                  <div>
                    <h2 className="font-bold" style={{ color: "var(--text-heading)" }}>
                      What can I do for you?
                    </h2>
                    <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                      I work with your goals, matches, requests, chats and session notes.
                    </p>
                  </div>
                </div>
                <ol className="mt-5 grid gap-3 sm:grid-cols-3">
                  {HOW_IT_WORKS.map((s, i) => (
                    <li
                      key={s.title}
                      className="rounded-xl border px-4 py-3"
                      style={{
                        backgroundColor: "var(--bg-card-inner)",
                        borderColor: "var(--border-row)",
                      }}
                    >
                      <p className="text-xs font-bold" style={{ color: "var(--brand-strong)" }}>
                        {i + 1}. {s.title}
                      </p>
                      <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
                        {s.text}
                      </p>
                    </li>
                  ))}
                </ol>
                <p
                  className="mt-6 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: "var(--text-muted)" }}
                >
                  Try asking
                </p>
                <div className="mt-2 flex flex-col gap-2">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void ask(s)}
                      disabled={!aiConfigured}
                      className="rounded-xl border px-4 py-2.5 text-left text-sm transition hover:opacity-80 disabled:opacity-50"
                      style={{ ...ghostStyle, backgroundColor: "var(--bg-card-inner)" }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </section>
            )}

            {turns.map((turn) =>
              turn.role === "user" ? (
                <div key={turn.id} className="flex justify-end">
                  <p
                    className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-md px-4 py-2.5 text-sm"
                    style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
                  >
                    {turn.text}
                  </p>
                </div>
              ) : (
                <AgentReply
                  key={turn.id}
                  turn={turn}
                  onEdit={(p, text) => setProposal(turn.id, p.id, { text })}
                  onApprove={(p) => void approve(turn.id, p)}
                  onDismiss={(p) => setProposal(turn.id, p.id, { status: "dismissed" })}
                />
              )
            )}
            <div ref={endRef} />
          </div>

          {/* ── Composer ── */}
          <form
            onSubmit={submit}
            className="sticky bottom-0 -mx-2 px-2 pb-6 pt-2"
            style={{ backgroundColor: "var(--bg-page)" }}
          >
            <div
              className="flex items-end gap-2 rounded-2xl border p-2 shadow-sm"
              style={cardStyle}
            >
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void ask(input);
                  }
                }}
                rows={1}
                maxLength={1000}
                placeholder="Ask Study Buddy anything…"
                aria-label="Message Study Buddy"
                disabled={!aiConfigured}
                className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-3 py-2 text-sm outline-none"
                style={{ color: "var(--text-sub)" }}
              />
              {running ? (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className={`${btnBase} h-10 border`}
                  style={ghostStyle}
                >
                  Stop
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!input.trim() || !aiConfigured}
                  aria-label="Send"
                  className={`${btnBase} h-10 w-10 px-0`}
                  style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
                >
                  <SendIcon />
                </button>
              )}
            </div>
            <p className="mt-2 text-center text-[11px]" style={{ color: "var(--text-footer)" }}>
              Study Buddy can make mistakes. It never sends anything without your approval.
            </p>
          </form>
        </div>
      </div>
    </PageLayout>
  );
}

// ── agent reply ──────────────────────────────────────────────────────────────

function AgentReply({
  turn,
  onEdit,
  onApprove,
  onDismiss,
}: {
  turn: AgentTurn;
  onEdit: (p: ProposalState, text: string) => void;
  onApprove: (p: ProposalState) => void;
  onDismiss: (p: ProposalState) => void;
}) {
  const [open, setOpen] = useState(true);
  const totalMs = turn.steps.reduce((sum, s) => sum + (s.ms ?? 0), 0);

  return (
    <div className="flex gap-3">
      <div
        className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
        style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand)" }}
      >
        <SparkIcon />
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        {/* Step trace */}
        {(turn.steps.length > 0 || turn.running) && (
          <div className="rounded-2xl border" style={cardStyle}>
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left"
            >
              <span className="text-xs font-semibold" style={{ color: "var(--text-sub)" }}>
                {turn.running
                  ? "Working…"
                  : `Used ${turn.steps.length} tool${turn.steps.length === 1 ? "" : "s"}${totalMs ? ` · ${(totalMs / 1000).toFixed(1)}s` : ""}`}
              </span>
              <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                {open ? "Hide steps" : "Show steps"}
              </span>
            </button>
            {open && (
              <ol className="border-t px-4 py-3" style={{ borderColor: "var(--border-row)" }}>
                {turn.thoughts.map((t, i) => (
                  <li
                    key={`t${i}`}
                    className="mb-2 text-xs italic"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {t}
                  </li>
                ))}
                {turn.steps.map((s) => (
                  <li key={s.id} className="flex items-start gap-2.5 py-1.5">
                    <StepDot status={s.status} />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold" style={{ color: "var(--text-heading)" }}>
                        {TOOL_LABELS[s.name] ?? s.name}
                        {s.kind === "action" && (
                          <span
                            className="ml-2 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
                            style={{ backgroundColor: "rgba(245,158,11,0.12)", color: "#b45309" }}
                          >
                            needs approval
                          </span>
                        )}
                      </p>
                      {s.summary && (
                        <p className="mt-0.5 text-xs" style={{ color: "var(--text-muted)" }}>
                          {s.summary}
                        </p>
                      )}
                    </div>
                    {s.ms !== undefined && (
                      <span
                        className="text-[10px] tabular-nums"
                        style={{ color: "var(--text-footer)" }}
                      >
                        {s.ms}ms
                      </span>
                    )}
                  </li>
                ))}
                {turn.running && (
                  <li className="flex items-center gap-2.5 py-1.5">
                    <StepDot status="running" />
                    <span className="text-xs" style={{ color: "var(--text-muted)" }}>
                      Thinking…
                    </span>
                  </li>
                )}
              </ol>
            )}
          </div>
        )}

        {/* Final answer */}
        {turn.final && (
          <p
            className="whitespace-pre-wrap rounded-2xl rounded-tl-md border px-4 py-3 text-sm leading-6"
            style={{ ...cardStyle, color: "var(--text-sub)" }}
          >
            {turn.final}
          </p>
        )}
        {turn.error && (
          <p
            role="alert"
            className="rounded-xl border px-4 py-3 text-sm"
            style={{
              backgroundColor: "rgba(220,38,38,0.06)",
              borderColor: "rgba(220,38,38,0.3)",
              color: "#dc2626",
            }}
          >
            {turn.error}
          </p>
        )}

        {/* Approval cards */}
        {turn.proposals.map((p) => (
          <ProposalCard
            key={p.id}
            state={p}
            onEdit={(text) => onEdit(p, text)}
            onApprove={() => onApprove(p)}
            onDismiss={() => onDismiss(p)}
          />
        ))}
      </div>
    </div>
  );
}

function StepDot({ status }: { status: Step["status"] }) {
  const color =
    status === "ok" ? "var(--brand)" : status === "error" ? "#dc2626" : "var(--text-muted)";
  return (
    <span
      className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${status === "running" ? "animate-pulse" : ""}`}
      style={{ backgroundColor: color }}
      aria-label={status}
    />
  );
}

function ProposalCard({
  state,
  onEdit,
  onApprove,
  onDismiss,
}: {
  state: ProposalState;
  onEdit: (text: string) => void;
  onApprove: () => void;
  onDismiss: () => void;
}) {
  const { proposal, status } = state;
  const isRequest = proposal.type === "connection_request";
  const locked = status === "sending" || status === "sent" || status === "dismissed";
  const max = isRequest ? 500 : 2000;

  return (
    <section
      className="rounded-2xl border p-4"
      style={{
        backgroundColor: "var(--bg-card)",
        borderColor: status === "sent" ? "var(--brand)" : "var(--brand-soft-border)",
        opacity: status === "dismissed" ? 0.6 : 1,
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <p
          className="text-[11px] font-bold uppercase tracking-wider"
          style={{ color: "var(--brand-strong)" }}
        >
          {isRequest ? "Partner request" : "Chat message"} · needs your approval
        </p>
        {status === "sent" && (
          <span className="text-xs font-semibold" style={{ color: "var(--brand)" }}>
            ✓ Sent
          </span>
        )}
        {status === "dismissed" && (
          <span className="text-xs" style={{ color: "var(--text-muted)" }}>
            Dismissed
          </span>
        )}
      </div>
      <p className="mt-2 text-sm font-semibold" style={{ color: "var(--text-heading)" }}>
        To {proposal.partner_name}
      </p>
      {isRequest && (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt style={{ color: "var(--text-muted)" }}>Topic</dt>
          <dd style={{ color: "var(--text-sub)" }}>{proposal.payload.session_topic}</dd>
          <dt style={{ color: "var(--text-muted)" }}>When</dt>
          <dd style={{ color: "var(--text-sub)" }}>
            {formatWindow(proposal.payload.proposed_start, proposal.payload.proposed_end)}
          </dd>
        </dl>
      )}
      <label className="mt-3 block">
        <span className="sr-only">Message</span>
        <textarea
          value={state.text}
          onChange={(e) => onEdit(e.target.value.slice(0, max))}
          disabled={locked}
          rows={3}
          className="w-full resize-y rounded-xl border px-3 py-2 text-sm outline-none focus:border-[var(--brand)] disabled:opacity-70"
          style={{
            backgroundColor: "var(--bg-card-inner)",
            borderColor: "var(--border-row)",
            color: "var(--text-sub)",
          }}
        />
      </label>
      {state.error && (
        <p role="alert" className="mt-1 text-xs font-medium" style={{ color: "#dc2626" }}>
          {state.error}
        </p>
      )}
      {!locked && (
        <div className="mt-3 flex gap-2">
          <button
            type="button"
            onClick={onApprove}
            disabled={!state.text.trim()}
            className={btnBase}
            style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
          >
            Approve &amp; send
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className={`${btnBase} border`}
            style={ghostStyle}
          >
            Dismiss
          </button>
        </div>
      )}
      {status === "sending" && (
        <p className="mt-3 text-xs" style={{ color: "var(--text-muted)" }}>
          Sending…
        </p>
      )}
      {status === "sent" && !isRequest && (
        <Link
          href={`/messages?c=${proposal.connection_id}`}
          className="mt-3 inline-block text-xs font-semibold underline"
          style={{ color: "var(--brand)" }}
        >
          Open chat
        </Link>
      )}
      {status === "sent" && isRequest && (
        <Link
          href="/requests"
          className="mt-3 inline-block text-xs font-semibold underline"
          style={{ color: "var(--brand)" }}
        >
          View in Requests
        </Link>
      )}
    </section>
  );
}
