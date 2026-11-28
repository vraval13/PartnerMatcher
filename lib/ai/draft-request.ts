/**
 * Smart Connect — draft a connection request for the student.
 *
 * POST /api/v1/ai/draft-request { goal_id, candidate_goal_id }
 *
 * The draft is built only from data the requester can already see on the
 * match card: both goals' study details and the availability overlap the
 * matching engine computes. Gemini picks a session topic, ONE of the real
 * shared time windows (by index — it never invents a time), a duration, and
 * a short message. The server then clamps everything to the window and to the
 * US-08 field limits.
 *
 * Nothing is sent from here. The student reviews and edits the draft, then
 * submits it through POST /api/v1/connections, which re-runs every US-08 /
 * US-09 check (eligibility, pause state, duplicate prevention).
 *
 * Privacy: no display names, emails, or user ids are sent to Gemini. The
 * greeting with the partner's display name is added server-side afterwards.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createStructuredCall } from "./gemini";
import { goal, matchingGoalSelection, reply, type DBGoal } from "../matching/http";
import { rankCandidates, ValidationError, type Goal } from "../matching/engine";
import { MatchingInformationError } from "../matching/information";
import { createRateLimiter } from "../matching/topic-tags";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUARTER_HOUR = 15 * 60_000;
const MIN_SESSION_MS = 30 * 60_000;
export const DURATIONS = [30, 45, 60, 90, 120] as const;
export const MAX_WINDOWS = 6;
const TOPIC_MAX = 200;
const MESSAGE_MAX = 500;

export type SessionWindow = { start: string; end: string };
export type DraftSource = "ai" | "template";
export type RequestDraft = {
  session_topic: string;
  proposed_start: string | null;
  proposed_end: string | null;
  message: string;
  window_index: number | null;
  windows: SessionWindow[];
  source: DraftSource;
};

/** Context handed to the drafter. Contains no names or identifiers. */
export type DraftContext = {
  requester: GoalSummary;
  partner: GoalSummary;
  topic_match: "exact" | "related";
  shared_tags: string[];
  windows: SessionWindow[];
  timezone: string;
};
type GoalSummary = {
  category: string;
  course_code: string | null;
  topic: string | null;
  assignment_id: string | null;
  due_date: string | null;
  subject_or_skill: string | null;
  exam_date: string | null;
  proficiency_level: string | null;
  location_preference: string;
  location: string | null;
};

/** Anything that can propose a raw draft. Injected in tests. */
export type RequestDrafter = (context: DraftContext) => Promise<unknown>;

/**
 * Turn the engine's overlapping intervals into bookable session windows:
 * starts are rounded up to the next quarter hour (and never in the past),
 * and windows shorter than 30 minutes are dropped.
 */
export function sessionWindows(
  overlaps: readonly SessionWindow[],
  now = new Date(),
  limit = MAX_WINDOWS
): SessionWindow[] {
  const out: SessionWindow[] = [];
  for (const slot of overlaps) {
    const rawStart = Math.max(Date.parse(slot.start), now.getTime());
    const start = Math.ceil(rawStart / QUARTER_HOUR) * QUARTER_HOUR;
    const end = Date.parse(slot.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < MIN_SESSION_MS) continue;
    out.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString() });
    if (out.length === limit) break;
  }
  return out;
}

/** Session end for a window: start + duration, never past the window's end. */
export function windowEnd(window: SessionWindow, minutes: number) {
  const start = Date.parse(window.start);
  return new Date(Math.min(Date.parse(window.end), start + minutes * 60_000)).toISOString();
}

function clean(value: unknown, max: number) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, max).trim();
}

function studyLabel(g: GoalSummary) {
  if (g.category === "exam_prep") return `${g.subject_or_skill ?? "exam"} exam prep`;
  if (g.category === "skill_practice") return `${g.subject_or_skill ?? "skill"} practice`;
  const detail = g.assignment_id ?? g.topic;
  return [g.course_code, detail].filter(Boolean).join(" · ") || "Study session";
}

function meetingPhrase(context: DraftContext) {
  const prefs = [context.requester.location_preference, context.partner.location_preference];
  if (prefs.includes("online")) return "online";
  const place = context.requester.location || context.partner.location;
  return prefs.every((p) => p === "in_person") && place
    ? `in person at ${place}`
    : "online or in person";
}

/** Deterministic draft used when Gemini is unavailable or returns unusable output. */
export function templateDraft(context: DraftContext, greetingName: string): RequestDraft {
  const window = context.windows[0] ?? null;
  const topic = clean(studyLabel(context.requester), TOPIC_MAX);
  return finalize(context, greetingName, {
    session_topic: topic,
    window_index: window ? 0 : null,
    duration_minutes: 60,
    body: `I'm working on ${topic} too and it looks like our schedules overlap. Would you like to study together? Happy to meet ${meetingPhrase(context)}.`,
    source: "template",
  });
}

function finalize(
  context: DraftContext,
  greetingName: string,
  draft: {
    session_topic: string;
    window_index: number | null;
    duration_minutes: number;
    body: string;
    source: DraftSource;
  }
): RequestDraft {
  const window = draft.window_index === null ? null : context.windows[draft.window_index];
  const greeting = `Hi ${clean(greetingName, 60) || "there"}! `;
  return {
    session_topic: draft.session_topic,
    proposed_start: window?.start ?? null,
    proposed_end: window ? windowEnd(window, draft.duration_minutes) : null,
    message: (greeting + draft.body).slice(0, MESSAGE_MAX).trim(),
    window_index: window ? draft.window_index : null,
    windows: context.windows,
    source: draft.source,
  };
}

/**
 * Build a draft. Never throws: any drafter failure, or output that does not
 * survive validation, falls back to the deterministic template.
 */
export async function buildDraft(
  context: DraftContext,
  greetingName: string,
  drafter: RequestDrafter | null = defaultDrafter()
): Promise<RequestDraft> {
  const fallback = templateDraft(context, greetingName);
  if (!drafter) return fallback;
  try {
    const raw = (await drafter(context)) as Record<string, unknown> | null;
    if (!raw || typeof raw !== "object") return fallback;
    const session_topic = clean(raw.session_topic, TOPIC_MAX);
    const body = clean(raw.message, MESSAGE_MAX - 70);
    if (!session_topic || !body) return fallback;
    const index = raw.window_index;
    const window_index = context.windows.length
      ? Number.isInteger(index) &&
        (index as number) >= 0 &&
        (index as number) < context.windows.length
        ? (index as number)
        : 0
      : null;
    const duration = DURATIONS.includes(raw.duration_minutes as (typeof DURATIONS)[number])
      ? (raw.duration_minutes as number)
      : 60;
    return finalize(context, greetingName, {
      session_topic,
      window_index,
      duration_minutes: duration,
      body,
      source: "ai",
    });
  } catch {
    return fallback;
  }
}

/* ------------------------------- Gemini drafter ------------------------------ */

const SYSTEM_PROMPT = `You help a university student write a short, friendly study-session request to a matched study partner.

You receive both students' study goals and a numbered list of time windows when both are free. Return:
- session_topic: a specific, concise session title (max 80 characters) based on what both students are studying. If the topics differ, focus on the shared tags.
- window_index: the index of the best window from the list. Prefer the earliest window that gives enough time, unless a deadline or exam date suggests otherwise.
- duration_minutes: a sensible session length that fits inside that window.
- message: 2 to 3 sentences, warm and professional, written in the first person by the requesting student. Mention the shared material and the proposed time in plain words, and the meeting format (online or in person). Do not include a greeting line, a sign-off, any names, contact details, links, or promises the student did not make.

Only use the windows provided; never propose another time.`;

const DRAFT_SCHEMA = {
  type: "object",
  properties: {
    session_topic: { type: "string" },
    window_index: { type: "integer" },
    duration_minutes: { type: "integer", enum: [...DURATIONS] },
    message: { type: "string" },
  },
  required: ["session_topic", "window_index", "duration_minutes", "message"],
  additionalProperties: false,
};

function describeWindow(window: SessionWindow, timezone: string) {
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(new Date(window.start));
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
  });
  return `${day}, ${time.format(new Date(window.start))}–${time.format(new Date(window.end))}`;
}

export function draftPrompt(context: DraftContext) {
  const goalLines = (label: string, g: GoalSummary) =>
    [
      `${label}:`,
      `  category: ${g.category}`,
      g.course_code && `  course: ${g.course_code}`,
      g.topic && `  topic: ${g.topic}`,
      g.assignment_id && `  assignment: ${g.assignment_id} (due ${g.due_date ?? "unknown"})`,
      g.subject_or_skill && `  subject or skill: ${g.subject_or_skill}`,
      g.exam_date && `  exam date: ${g.exam_date}`,
      g.proficiency_level && `  level: ${g.proficiency_level}`,
      `  meeting preference: ${g.location_preference}${g.location ? ` (${g.location})` : ""}`,
    ]
      .filter(Boolean)
      .join("\n");
  return [
    goalLines("Requesting student", context.requester),
    goalLines("Partner", context.partner),
    `Topic match: ${context.topic_match}${context.shared_tags.length ? ` (shared tags: ${context.shared_tags.join(", ")})` : ""}`,
    `Shared free windows (times in ${context.timezone}):`,
    ...context.windows.map((w, i) => `  ${i}: ${describeWindow(w, context.timezone)}`),
  ].join("\n");
}

export function createGeminiDrafter(
  apiKey: string | undefined = process.env.GEMINI_API_KEY
): RequestDrafter | null {
  const call = createStructuredCall(apiKey);
  if (!call) return null;
  return (context) =>
    call({
      system: SYSTEM_PROMPT,
      schema: DRAFT_SCHEMA,
      maxTokens: 800,
      user: draftPrompt(context),
    });
}

let cachedDrafter: RequestDrafter | null | undefined;
function defaultDrafter() {
  if (cachedDrafter === undefined) cachedDrafter = createGeminiDrafter();
  return cachedDrafter;
}

/* --------------------------------- Handler ---------------------------------- */

function summary(g: Goal): GoalSummary {
  return {
    category: g.category ?? "course",
    course_code: g.course_code,
    topic: g.topic,
    assignment_id: g.assignment_id,
    due_date: g.due_date,
    subject_or_skill: g.subject_or_skill ?? null,
    exam_date: g.exam_date ?? null,
    proficiency_level: g.proficiency_level ?? null,
    location_preference: g.location_preference,
    location: g.location || null,
  };
}

const draftLimiter = createRateLimiter(10, 60_000);

export async function draftConnectionRequest(
  db: SupabaseClient,
  request: Request,
  drafter?: RequestDrafter | null,
  allow: (key: string) => boolean = draftLimiter,
  now = new Date()
) {
  const unavailable = () =>
    reply(
      {
        error: "This student is no longer in your results for this goal.",
        code: "CANDIDATE_NOT_IN_RESULTS",
      },
      404
    );
  try {
    const { data: auth, error: authError } = await db.auth.getUser();
    const userId = !authError && auth.user ? auth.user.id : null;
    if (!userId) return reply({ error: "Sign in to draft a connection request." }, 401);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
    }
    const v = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const field_errors = (["goal_id", "candidate_goal_id"] as const)
      .filter((field) => typeof v[field] !== "string" || !UUID.test(v[field] as string))
      .map((field) => ({ field, message: `A valid ${field} is required.` }));
    if (field_errors.length)
      return reply({ error: field_errors[0].message, code: "INVALID_INPUT", field_errors }, 422);

    if (!allow(userId))
      return reply(
        { error: "Too many drafts. Wait a minute and try again.", code: "RATE_LIMITED" },
        429
      );

    const own = await db
      .from("matching_goals")
      .select(matchingGoalSelection)
      .eq("id", v.goal_id as string)
      .eq("user_id", userId)
      .is("archived_at", null)
      .maybeSingle();
    if (own.error) throw own.error;
    if (!own.data) return reply({ error: "Goal not found." }, 404);

    const other = await db
      .from("matching_goals")
      .select(matchingGoalSelection)
      .eq("id", v.candidate_goal_id as string)
      .eq("is_listed", true)
      .is("archived_at", null)
      .maybeSingle();
    if (other.error) throw other.error;
    if (!other.data) return unavailable();

    const query = goal(own.data as DBGoal);
    const candidate = goal(other.data as DBGoal);
    // Same eligibility and overlap as the search results — no match, no draft.
    const [match] = rankCandidates(query, [candidate], now);
    if (!match) return unavailable();

    const context: DraftContext = {
      requester: summary(query),
      partner: summary(candidate),
      topic_match: match.topic_match,
      shared_tags: match.shared_tags,
      windows: sessionWindows(match.overlapping_slots, now),
      timezone: query.timezone,
    };
    return reply(await buildDraft(context, candidate.display_name, drafter));
  } catch (error) {
    if (error instanceof ValidationError || error instanceof MatchingInformationError)
      return reply({ error: error.message, code: "INVALID_GOAL" }, 422);
    return reply({ error: "Drafting is unavailable right now. Please try again later." }, 503);
  }
}
