/**
 * Study Buddy agent — tools.
 *
 * Every tool is a thin adapter over an existing, tested HTTP handler, called
 * with the signed-in student's Supabase client. So the agent gets exactly the
 * same auth, validation, RLS and rate limits as the app's own pages — it can
 * never see or do more than the student could.
 *
 * Two kinds of tools:
 *   - "read"   tools run immediately (list goals, find matches, draft, notes…).
 *   - "action" tools NEVER perform the action. They validate a proposal and
 *     hand it to the UI as an approval card; only the student's click sends
 *     it, through the normal endpoint, which re-runs every check
 *     (human-in-the-loop).
 *
 * Results sent back to the model are compact and omit user ids and emails.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { findMatches, listGoals, previewPartner } from "../matching/http";
import type { Goal } from "../matching/engine";
import { draftConnectionRequest, sessionWindows } from "../ai/draft-request";
import { getReceivedRequests, getSentRequests } from "../connections/http";
import { displayNames, listConversations, loadConnection } from "../chat/http";
import { MAX_MESSAGE_LENGTH, type Conversation } from "../chat/shared";
import { listNotes, type SessionNote } from "../ai/session-notes";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export type ToolContext = {
  db: SupabaseClient;
  now: Date;
  /** The student's browser timezone, used for human-readable times. */
  timezone: string;
};

export type ConnectionRequestProposal = {
  type: "connection_request";
  partner_name: string;
  payload: {
    goal_id: string;
    candidate_goal_id: string;
    session_topic: string;
    proposed_start: string;
    proposed_end: string;
    message: string;
  };
};
export type MessageProposal = {
  type: "message";
  partner_name: string;
  connection_id: string;
  body: string;
};
export type Proposal = ConnectionRequestProposal | MessageProposal;

export type ToolOutcome = {
  /** Sent back to the model. */
  result: Record<string, unknown>;
  /** One line for the step trace in the UI. */
  summary: string;
  ok: boolean;
  proposal?: Proposal;
};

export type AgentTool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  kind: "read" | "action";
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolOutcome>;
};

// ── helpers ──────────────────────────────────────────────────────────────────

const post = (value: unknown) =>
  new Request("http://agent.local/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });

async function json(response: Response) {
  return (await response.json().catch(() => ({}))) as Record<string, unknown>;
}

function failed(response: Response, body: Record<string, unknown>, what: string): ToolOutcome {
  const error = typeof body.error === "string" ? body.error : `${what} failed.`;
  return { ok: false, result: { error, status: response.status }, summary: error };
}

const invalid = (message: string): ToolOutcome => ({
  ok: false,
  result: { error: message },
  summary: message,
});

function str(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** "Tue, Dec 2, 6:00 PM – 7:30 PM" in the student's timezone. */
export function describeWindow(start: string, end: string, timezone: string) {
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(start));
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
  });
  return `${day}, ${time.format(new Date(start))} – ${time.format(new Date(end))}`;
}

function goalLabel(g: Goal) {
  if (g.category === "exam_prep")
    return `${g.subject_or_skill ?? "Exam"} exam prep (${g.exam_date})`;
  if (g.category === "skill_practice") return `${g.subject_or_skill ?? "Skill"} practice`;
  const detail = g.mode === "assignment" ? g.assignment_id : g.topic;
  return [g.course_code, detail].filter(Boolean).join(" · ");
}

// ── read tools ───────────────────────────────────────────────────────────────

const listMyGoals: AgentTool = {
  name: "list_my_goals",
  kind: "read",
  description:
    "List the student's active learning goals (course topics, assignments, exam prep, skill practice) with their weekly availability. Call this first to get goal ids.",
  parameters: { type: "object", properties: {} },
  async run(_args, { db }) {
    const response = await listGoals(db);
    const body = await json(response);
    if (!response.ok) return failed(response, body, "Loading goals");
    const goals = (body.goals as Goal[]) ?? [];
    return {
      ok: true,
      summary: `Found ${goals.length} active goal${goals.length === 1 ? "" : "s"}.`,
      result: {
        goals: goals.map((g) => ({
          goal_id: g.id,
          label: goalLabel(g),
          category: g.category ?? "course",
          due_date: g.due_date ?? null,
          exam_date: g.exam_date ?? null,
          timezone: g.timezone,
          listed_for_matching: g.is_listed,
          weekly_availability: g.availability.map(
            (s) => `${DAYS[s.weekday] ?? s.weekday} ${s.start_time}–${s.end_time}`
          ),
        })),
      },
    };
  },
};

const findMatchesTool: AgentTool = {
  name: "find_matches",
  kind: "read",
  description:
    "Find and rank study partners for one of the student's goals. Returns each candidate's score (0-100+), topic match, shared tags, and the next free time windows both students share (with exact ISO start/end to use in proposals).",
  parameters: {
    type: "object",
    properties: {
      goal_id: { type: "string", description: "Goal id from list_my_goals." },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 8,
        description: "Max candidates (default 5).",
      },
    },
    required: ["goal_id"],
  },
  async run(args, { db, now, timezone }) {
    const goalId = str(args.goal_id);
    if (!UUID.test(goalId)) return invalid("goal_id must be a goal id from list_my_goals.");
    const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 8);
    const response = await findMatches(db, post({ goal_id: goalId }), now);
    const body = await json(response);
    if (!response.ok) return failed(response, body, "Finding matches");
    type M = {
      candidate_goal_id: string;
      display_name: string;
      final_score: number;
      topic_match: string;
      shared_tags: string[];
      topic: string | null;
      proficiency_level: string | null;
      location_preference: string;
      overlap_minutes: number;
      overlapping_slots: { start: string; end: string }[];
    };
    const matches = ((body.matches as M[]) ?? []).slice(0, limit);
    return {
      ok: true,
      summary: matches.length
        ? `Ranked ${matches.length} partner${matches.length === 1 ? "" : "s"}; top: ${matches[0].display_name} (${Math.round(matches[0].final_score)}).`
        : "No suitable partners right now.",
      result: {
        matches: matches.map((m) => ({
          candidate_goal_id: m.candidate_goal_id,
          name: m.display_name,
          score: Math.round(m.final_score),
          topic_match: m.topic_match,
          their_topic: m.topic,
          shared_tags: m.shared_tags,
          level: m.proficiency_level,
          meets: m.location_preference,
          shared_minutes_next_two_weeks: m.overlap_minutes,
          next_shared_windows: sessionWindows(m.overlapping_slots, now, 3).map((w) => ({
            start: w.start,
            end: w.end,
            label: describeWindow(w.start, w.end, timezone),
          })),
        })),
      },
    };
  },
};

const draftRequestTool: AgentTool = {
  name: "draft_request",
  kind: "read",
  description:
    "Use the Smart Connect drafter to write a session topic, pick one of the shared windows, and draft a friendly request message for a candidate. Does not send anything.",
  parameters: {
    type: "object",
    properties: {
      goal_id: { type: "string" },
      candidate_goal_id: { type: "string", description: "From find_matches." },
    },
    required: ["goal_id", "candidate_goal_id"],
  },
  async run(args, { db, now, timezone }) {
    const response = await draftConnectionRequest(
      db,
      post({ goal_id: str(args.goal_id), candidate_goal_id: str(args.candidate_goal_id) }),
      undefined,
      undefined,
      now
    );
    const body = await json(response);
    if (!response.ok) return failed(response, body, "Drafting");
    const start = body.proposed_start as string | null;
    const end = body.proposed_end as string | null;
    return {
      ok: true,
      summary: `Drafted "${String(body.session_topic)}"${start && end ? ` for ${describeWindow(start, end, timezone)}` : ""}.`,
      result: {
        session_topic: body.session_topic,
        proposed_start: start,
        proposed_end: end,
        when: start && end ? describeWindow(start, end, timezone) : null,
        message: body.message,
      },
    };
  },
};

const listConnectionsTool: AgentTool = {
  name: "list_my_connections",
  kind: "read",
  description:
    "List the student's partner requests and partners: requests waiting for the student's answer, requests the student sent, and accepted partners with chat (connection_id, unread messages).",
  parameters: { type: "object", properties: {} },
  async run(_args, { db, timezone }) {
    const [received, sent, chats] = await Promise.all([
      getReceivedRequests(db),
      getSentRequests(db),
      listConversations(db),
    ]);
    const [r, s, c] = await Promise.all([json(received), json(sent), json(chats)]);
    if (!received.ok) return failed(received, r, "Loading requests");
    type Req = {
      requester_display_name?: string | null;
      receiver_display_name?: string | null;
      session_topic: string | null;
      proposed_start: string | null;
      proposed_end: string | null;
      status: string;
    };
    const when = (q: Req) =>
      q.proposed_start && q.proposed_end
        ? describeWindow(q.proposed_start, q.proposed_end, timezone)
        : null;
    const incoming = ((r.requests as Req[]) ?? []).filter((q) => q.status === "pending");
    const outgoing = ((s.requests as Req[]) ?? []).filter((q) => q.status === "pending");
    const partners = (c.conversations as Conversation[]) ?? [];
    return {
      ok: true,
      summary: `${incoming.length} waiting for you, ${outgoing.length} sent, ${partners.length} partner${partners.length === 1 ? "" : "s"}.`,
      result: {
        waiting_for_your_answer: incoming.map((q) => ({
          from: q.requester_display_name ?? "A student",
          topic: q.session_topic,
          when: when(q),
        })),
        sent_pending: outgoing.map((q) => ({
          to: q.receiver_display_name ?? "A student",
          topic: q.session_topic,
          when: when(q),
        })),
        partners: partners.map((p) => ({
          connection_id: p.connection_id,
          name: p.partner_name ?? "Partner",
          topic: p.session_topic,
          unread_messages: p.unread_count,
          last_message: p.last_message?.kind === "text" ? p.last_message.body.slice(0, 120) : null,
        })),
      },
    };
  },
};

const sessionNotesTool: AgentTool = {
  name: "get_session_notes",
  kind: "read",
  description:
    "Read the AI notes from previous study sessions with an accepted partner: summaries, topics covered, action items and the suggested plan for next time. Use it to plan a follow-up session.",
  parameters: {
    type: "object",
    properties: {
      connection_id: { type: "string", description: "From list_my_connections partners." },
    },
    required: ["connection_id"],
  },
  async run(args, { db }) {
    const response = await listNotes(db, str(args.connection_id));
    const body = await json(response);
    if (!response.ok) return failed(response, body, "Loading notes");
    const notes = ((body.notes as SessionNote[]) ?? []).slice(0, 3);
    return {
      ok: true,
      summary: notes.length
        ? `Read ${notes.length} session note${notes.length === 1 ? "" : "s"}.`
        : "No session notes yet.",
      result: {
        notes: notes.map((n) => ({
          date: n.created_at.slice(0, 10),
          title: n.title,
          summary: n.summary,
          topics: n.topics,
          action_items: n.action_items.map((a) => ({
            task: a.task,
            owner:
              a.owner === "both"
                ? "both"
                : (a.owner === "author") === n.mine
                  ? "the student"
                  : "the partner",
          })),
          next_session: n.next_session,
        })),
      },
    };
  },
};

// ── action tools (proposals only) ────────────────────────────────────────────

const proposeRequestTool: AgentTool = {
  name: "propose_connection_request",
  kind: "action",
  description:
    "Prepare a study-partner request for the student to approve. This does NOT send it: the student sees an approval card and decides. Use a start/end inside one of the candidate's next_shared_windows.",
  parameters: {
    type: "object",
    properties: {
      goal_id: { type: "string" },
      candidate_goal_id: { type: "string" },
      session_topic: { type: "string", description: "Max 200 characters." },
      proposed_start: { type: "string", description: "ISO 8601 date-time." },
      proposed_end: { type: "string", description: "ISO 8601 date-time." },
      message: { type: "string", description: "Max 500 characters, first person." },
    },
    required: [
      "goal_id",
      "candidate_goal_id",
      "session_topic",
      "proposed_start",
      "proposed_end",
      "message",
    ],
  },
  async run(args, { db, now, timezone }) {
    const goal_id = str(args.goal_id);
    const candidate_goal_id = str(args.candidate_goal_id);
    const session_topic = str(args.session_topic).slice(0, 200);
    const message = str(args.message).slice(0, 500);
    const start = Date.parse(str(args.proposed_start));
    const end = Date.parse(str(args.proposed_end));
    if (!UUID.test(goal_id) || !UUID.test(candidate_goal_id))
      return invalid(
        "goal_id and candidate_goal_id must come from list_my_goals and find_matches."
      );
    if (!session_topic) return invalid("session_topic is required.");
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
      return invalid("proposed_start and proposed_end must be ISO date-times, end after start.");
    if (start < now.getTime() - 60_000) return invalid("The proposed time is in the past.");
    if (end - start > 4 * 60 * 60_000) return invalid("Sessions can be at most 4 hours.");

    // Confirms the candidate is still in this goal's results, and gets the name.
    const response = await previewPartner(db, goal_id, candidate_goal_id, now);
    const body = await json(response);
    if (!response.ok) return failed(response, body, "Checking the partner");
    const profile = body.profile as { display_name: string };
    const proposed_start = new Date(start).toISOString();
    const proposed_end = new Date(end).toISOString();
    return {
      ok: true,
      summary: `Prepared a request to ${profile.display_name} for ${describeWindow(proposed_start, proposed_end, timezone)} — waiting for your approval.`,
      result: { status: "awaiting_student_approval", partner: profile.display_name },
      proposal: {
        type: "connection_request",
        partner_name: profile.display_name,
        payload: {
          goal_id,
          candidate_goal_id,
          session_topic,
          proposed_start,
          proposed_end,
          message,
        },
      },
    };
  },
};

const proposeMessageTool: AgentTool = {
  name: "propose_message",
  kind: "action",
  description:
    "Prepare a chat message to an accepted partner for the student to approve. This does NOT send it: the student sees an approval card and can edit it first.",
  parameters: {
    type: "object",
    properties: {
      connection_id: { type: "string", description: "From list_my_connections partners." },
      body: { type: "string", description: `Max ${MAX_MESSAGE_LENGTH} characters.` },
    },
    required: ["connection_id", "body"],
  },
  async run(args, { db }) {
    const connection_id = str(args.connection_id);
    const body = str(args.body).slice(0, MAX_MESSAGE_LENGTH);
    if (!UUID.test(connection_id))
      return invalid("connection_id must come from list_my_connections.");
    if (!body) return invalid("body is required.");
    const { data } = await db.auth.getUser();
    if (!data.user) return invalid("Not signed in.");
    const row = await loadConnection(db, connection_id, data.user.id);
    if (!row || row.status !== "accepted")
      return invalid("You can message only accepted partners from list_my_connections.");
    const partnerId = row.requester_id === data.user.id ? row.receiver_id : row.requester_id;
    const name = (await displayNames(db, [partnerId]))[partnerId] ?? "your partner";
    return {
      ok: true,
      summary: `Prepared a message to ${name} — waiting for your approval.`,
      result: { status: "awaiting_student_approval", partner: name },
      proposal: { type: "message", partner_name: name, connection_id, body },
    };
  },
};

export const AGENT_TOOLS: AgentTool[] = [
  listMyGoals,
  findMatchesTool,
  draftRequestTool,
  listConnectionsTool,
  sessionNotesTool,
  proposeRequestTool,
  proposeMessageTool,
];
