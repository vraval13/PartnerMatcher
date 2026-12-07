/**
 * AI assists (Sprint 5 · US-26)
 *
 * Smart Connect (draft a connection request)
 *   SC1: only real shared windows are offered; the AI picks one by index and
 *        can never invent a time. Out-of-range picks and odd durations clamp.
 *   SC2: any AI failure or unusable output falls back to a template draft.
 *   SC3: no names are sent to Gemini; the greeting is added server-side.
 *   SC4: the endpoint enforces auth, input, rate limit, ownership, and the
 *        same eligibility as search (no match → no draft).
 *
 * Goal from one sentence
 *   GS1: AI output is normalized as untrusted input (enums, dates, slots).
 *   GS2: the merged form is checked with the unchanged goal validators.
 *   GS3: the endpoint enforces auth, text length, availability, rate limit.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import {
  buildDraft,
  createGeminiDrafter,
  draftConnectionRequest,
  draftPrompt,
  sessionWindows,
  templateDraft,
  windowEnd,
  type DraftContext,
} from "../lib/ai/draft-request";
import {
  createGeminiGoalParser,
  draftIssues,
  normalizeDraft,
  parseGoalFromText,
} from "../lib/ai/goal-parser";
import { filledFields, mergeDraft, type GoalDraft } from "../lib/ai/goal-draft";
import type { GoalInput } from "../lib/matching/engine";

const userId = "11111111-1111-4111-8111-111111111111";
const goalId = "22222222-2222-4222-8222-222222222222";
const otherId = "33333333-3333-4333-8333-333333333333";
const now = new Date("2026-11-02T12:00:00Z"); // a Monday

// ── helpers ──────────────────────────────────────────────────────────────────

function db(lookup: (url: URL) => unknown, signedIn = true) {
  const client = createClient("https://example.supabase.co", "public-test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) =>
        new Response(JSON.stringify(lookup(new URL(String(input))) ?? null), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    },
  });
  Object.defineProperty(client, "auth", {
    value: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({
        data: { user: signedIn ? { id: userId } : null },
        error: signedIn ? null : new Error("No session"),
      }),
    },
  });
  return client;
}
const post = (value: unknown) =>
  new Request("http://localhost/api", {
    method: "POST",
    body: typeof value === "string" ? value : JSON.stringify(value),
  });
const allowAll = () => true;
const denyAll = () => false;

function row(id: string, owner: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    user_id: owner,
    information_version: 2,
    category: "course",
    subject_or_skill: "Databases",
    proficiency_level: "intermediate",
    exam_date: null,
    prep_start: null,
    prep_end: null,
    mode: "course",
    display_name: name,
    institution: "NYU",
    course_code: "CS-GY 6083",
    topic: "SQL joins",
    topic_tags: ["sql", "joins"],
    assignment_id: null,
    due_date: null,
    timezone: "UTC",
    location_preference: "online",
    location: "",
    is_listed: true,
    archived_at: null,
    matching_availability: [
      { weekday: 0, start_time: "14:00:00", end_time: "16:00:00", timezone: "UTC" },
    ],
    ...extra,
  };
}

const W = [
  { start: "2026-11-02T14:00:00.000Z", end: "2026-11-02T16:00:00.000Z" },
  { start: "2026-11-09T14:00:00.000Z", end: "2026-11-09T14:45:00.000Z" },
];

function context(p: Partial<DraftContext> = {}): DraftContext {
  const summary = {
    category: "course",
    course_code: "CS-GY 6083",
    topic: "SQL joins",
    assignment_id: null,
    due_date: null,
    subject_or_skill: "Databases",
    exam_date: null,
    proficiency_level: "intermediate",
    location_preference: "online",
    location: null,
  };
  return {
    requester: summary,
    partner: summary,
    topic_match: "exact",
    shared_tags: [],
    windows: W,
    timezone: "UTC",
    ...p,
  };
}

// ── SC1: windows ─────────────────────────────────────────────────────────────

test("SC1: windows round up to the quarter hour, skip the past, drop < 30 min", () => {
  const out = sessionWindows(
    [
      { start: "2026-11-02T10:00:00Z", end: "2026-11-02T12:20:00Z" }, // only 20 min left
      { start: "2026-11-02T13:07:00Z", end: "2026-11-02T15:00:00Z" },
      { start: "2026-11-03T09:00:00Z", end: "2026-11-03T09:29:00Z" }, // too short
    ],
    now
  );
  assert.deepEqual(out, [{ start: "2026-11-02T13:15:00.000Z", end: "2026-11-02T15:00:00.000Z" }]);
});

test("SC1: windows are capped by the limit", () => {
  const many = Array.from({ length: 10 }, (_, i) => ({
    start: `2026-11-1${i}T14:00:00Z`,
    end: `2026-11-1${i}T16:00:00Z`,
  }));
  assert.equal(sessionWindows(many, now).length, 6);
  assert.equal(sessionWindows(many, now, 2).length, 2);
});

test("SC1: session end never passes the window end", () => {
  assert.equal(windowEnd(W[0], 60), "2026-11-02T15:00:00.000Z");
  assert.equal(windowEnd(W[1], 120), "2026-11-09T14:45:00.000Z");
});

test("SC1: AI picks a window by index; out-of-range index and odd durations clamp", async () => {
  const pick = await buildDraft(context(), "Ada", async () => ({
    session_topic: "Joins practice",
    window_index: 1,
    duration_minutes: 30,
    message: "Let's work through join problems.",
  }));
  assert.equal(pick.source, "ai");
  assert.equal(pick.proposed_start, W[1].start);
  assert.equal(pick.proposed_end, "2026-11-09T14:30:00.000Z");

  const wild = await buildDraft(context(), "Ada", async () => ({
    session_topic: "Joins practice",
    window_index: 42,
    duration_minutes: 17,
    message: "Let's work through join problems.",
  }));
  assert.equal(wild.window_index, 0);
  assert.equal(wild.proposed_start, W[0].start);
  assert.equal(wild.proposed_end, "2026-11-02T15:00:00.000Z", "falls back to 60 minutes");
});

test("SC1: with no shared windows the draft has no proposed time", async () => {
  const draft = await buildDraft(context({ windows: [] }), "Ada", async () => ({
    session_topic: "Joins",
    window_index: 0,
    duration_minutes: 60,
    message: "Want to study?",
  }));
  assert.equal(draft.proposed_start, null);
  assert.equal(draft.proposed_end, null);
  assert.equal(draft.window_index, null);
});

// ── SC2: fallback ────────────────────────────────────────────────────────────

test("SC2: drafter errors, junk, or empty fields fall back to the template", async () => {
  const template = templateDraft(context(), "Ada");
  assert.equal(template.source, "template");
  assert.equal(template.proposed_start, W[0].start);
  assert.match(template.session_topic, /CS-GY 6083/);
  for (const drafter of [
    async () => {
      throw new Error("timeout");
    },
    async () => "nope",
    async () => ({ session_topic: "  ", message: "hi", window_index: 0, duration_minutes: 60 }),
    async () => ({ session_topic: "Topic", message: "", window_index: 0, duration_minutes: 60 }),
  ])
    assert.deepEqual(await buildDraft(context(), "Ada", drafter), template);
  assert.deepEqual(await buildDraft(context(), "Ada", null), template);
});

test("SC2: no GEMINI_API_KEY means no Gemini drafter or parser", () => {
  assert.equal(createGeminiDrafter(""), null);
  assert.equal(createGeminiGoalParser(""), null);
});

test("SC2: AI fields are trimmed and capped to the request limits", async () => {
  const draft = await buildDraft(context(), "Ada", async () => ({
    session_topic: "x".repeat(400),
    window_index: 0,
    duration_minutes: 60,
    message: "y".repeat(900),
  }));
  assert.equal(draft.session_topic.length, 200);
  assert.ok(draft.message.length <= 500);
});

// ── SC3: privacy ─────────────────────────────────────────────────────────────

test("SC3: the greeting is added server-side; the prompt contains no names", async () => {
  let seen: DraftContext | null = null;
  const draft = await buildDraft(context(), "Ada", async (c) => {
    seen = c;
    return { session_topic: "Joins", window_index: 0, duration_minutes: 60, message: "Study?" };
  });
  assert.equal(draft.message, "Hi Ada! Study?");
  assert.ok(seen);
  assert.doesNotMatch(JSON.stringify(seen) + draftPrompt(context()), /Ada/);
});

// ── SC4: endpoint ────────────────────────────────────────────────────────────

test("SC4: draft endpoint rejects signed-out, bad JSON, bad ids, and rate-limited users", async () => {
  const client = db(() => null);
  const body = { goal_id: goalId, candidate_goal_id: otherId };
  assert.equal(
    (
      await draftConnectionRequest(
        db(() => null, false),
        post(body),
        null,
        allowAll,
        now
      )
    ).status,
    401
  );
  const badJson = await draftConnectionRequest(client, post("{"), null, allowAll, now);
  assert.equal(badJson.status, 422);
  assert.equal((await badJson.json()).code, "INVALID_JSON");
  const badIds = await draftConnectionRequest(client, post({ goal_id: "x" }), null, allowAll, now);
  assert.equal(badIds.status, 422);
  assert.equal((await badIds.json()).field_errors.length, 2);
  const limited = await draftConnectionRequest(client, post(body), null, denyAll, now);
  assert.equal(limited.status, 429);
});

test("SC4: own goal must exist; candidate must still be listed and matching", async () => {
  const body = { goal_id: goalId, candidate_goal_id: otherId };
  const missing = await draftConnectionRequest(
    db(() => null),
    post(body),
    null,
    allowAll,
    now
  );
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, "Goal not found.");

  const own = row(goalId, userId, "Me");
  const gone = await draftConnectionRequest(
    db((url) => (url.searchParams.get("id") === `eq.${goalId}` ? own : null)),
    post(body),
    null,
    allowAll,
    now
  );
  assert.equal(gone.status, 404);
  assert.equal((await gone.json()).code, "CANDIDATE_NOT_IN_RESULTS");

  const otherCourse = row(otherId, "someone", "Ada", { course_code: "MA-UY 1024" });
  const noMatch = await draftConnectionRequest(
    db((url) => (url.searchParams.get("id") === `eq.${goalId}` ? own : otherCourse)),
    post(body),
    null,
    allowAll,
    now
  );
  assert.equal(noMatch.status, 404);
});

test("SC4: a matching candidate gets a draft in a real shared window", async () => {
  const own = row(goalId, userId, "Me");
  const other = row(otherId, "someone", "Ada");
  const res = await draftConnectionRequest(
    db((url) => (url.searchParams.get("id") === `eq.${goalId}` ? own : other)),
    post({ goal_id: goalId, candidate_goal_id: otherId }),
    null,
    allowAll,
    now
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.source, "template");
  assert.ok(data.windows.length > 0);
  assert.equal(data.proposed_start, data.windows[0].start);
  assert.match(data.message, /^Hi Ada! /);
  const start = Date.parse(data.proposed_start);
  assert.ok(start >= now.getTime());
  assert.equal(new Date(start).getUTCDay(), 1, "Monday 14:00–16:00 UTC overlap");
});

// ── GS1: normalization ───────────────────────────────────────────────────────

const parsed = {
  category: "course",
  mode: null,
  subject_or_skill: "Databases",
  proficiency_level: "expert", // not an allowed level
  institution: "NYU",
  course_code: "CS-GY 6083",
  topic: null,
  assignment_id: "HW3",
  due_date: "2026-11-06",
  exam_date: "2026-12-01", // ignored for course goals
  prep_start: null,
  prep_end: null,
  timezone: "America/New_York",
  location_preference: "online",
  location: null,
  availability: [
    { weekday: 0, start_time: "18:00", end_time: "21:00" },
    { weekday: 0, start_time: "18:00", end_time: "21:00" }, // duplicate
    { weekday: 7, start_time: "18:00", end_time: "21:00" }, // bad weekday
    { weekday: 1, start_time: "21:00", end_time: "18:00" }, // end before start
    { weekday: 2, start_time: "6pm", end_time: "9pm" }, // bad format
  ],
};

test("GS1: normalizeDraft keeps valid fields and drops invalid ones", () => {
  const draft = normalizeDraft(parsed);
  assert.ok(draft);
  assert.equal(draft.mode, "assignment", "assignment details imply assignment mode");
  assert.equal(draft.proficiency_level, null);
  assert.equal(draft.exam_date, null);
  assert.deepEqual(draft.availability, [{ weekday: 0, start_time: "18:00", end_time: "21:00" }]);
  assert.deepEqual(filledFields(draft), [
    "category",
    "mode",
    "subject_or_skill",
    "institution",
    "course_code",
    "assignment_id",
    "due_date",
    "timezone",
    "location_preference",
    "availability",
  ]);
});

test("GS1: no category, bad dates, and bad time zones are rejected", () => {
  assert.equal(normalizeDraft({ ...parsed, category: "party" }), null);
  assert.equal(normalizeDraft("course"), null);
  assert.equal(normalizeDraft([]), null);
  const draft = normalizeDraft({ ...parsed, due_date: "2026-02-30", timezone: "Mars/Base" });
  assert.equal(draft?.due_date, null);
  assert.equal(draft?.timezone, null);
});

// ── GS2: merge + unchanged validation ────────────────────────────────────────

const current: GoalInput = {
  information_version: 2,
  category: "skill_practice",
  mode: null,
  subject_or_skill: "Spanish",
  proficiency_level: "beginner",
  display_name: "Me",
  institution: null,
  course_code: null,
  topic: null,
  topic_tags: ["old"],
  assignment_id: null,
  due_date: null,
  timezone: "UTC",
  location_preference: "in_person",
  location: "Bobst",
  is_listed: true,
  availability: [{ weekday: 4, start_time: "10:00", end_time: "11:00", timezone: "UTC" }],
} as GoalInput;

test("GS2: mergeDraft: draft wins, gaps keep current values, tags reset", () => {
  const draft = normalizeDraft(parsed) as GoalDraft;
  const merged = mergeDraft(draft, current);
  assert.equal(merged.category, "course");
  assert.equal(merged.course_code, "CS-GY 6083");
  assert.equal(merged.proficiency_level, "beginner", "kept from the form");
  assert.equal(merged.location_preference, "online");
  assert.deepEqual(merged.topic_tags, []);
  assert.deepEqual(merged.availability, [
    { weekday: 0, start_time: "18:00", end_time: "21:00", timezone: "America/New_York" },
  ]);
  const noSlots = mergeDraft({ ...draft, availability: [], timezone: null }, current);
  assert.deepEqual(noSlots.availability, current.availability);
  assert.equal(noSlots.timezone, "UTC");
});

test("GS2: draftIssues reports what the real validators still need", () => {
  const draft = normalizeDraft(parsed) as GoalDraft;
  const issues = draftIssues(draft, { ...current }, now);
  assert.ok(
    issues.some((i) => i.field === "topic"),
    "course topic is still required"
  );
  assert.deepEqual(draftIssues({ ...draft, topic: "Normalization" }, { ...current }, now), []);
});

// ── GS3: endpoint ────────────────────────────────────────────────────────────

test("GS3: parse endpoint statuses", async () => {
  const text = { text: "Partner for CS-GY 6083 HW3, due Friday, free weekday evenings EST" };
  const ok = async () => parsed;
  const client = db(() => null);
  assert.equal(
    (
      await parseGoalFromText(
        db(() => null, false),
        post(text),
        ok
      )
    ).status,
    401
  );
  assert.equal((await parseGoalFromText(client, post("{"), ok)).status, 422);
  const short = await parseGoalFromText(client, post({ text: "hi" }), ok, allowAll, now);
  assert.equal((await short.json()).code, "INVALID_TEXT");
  const off = await parseGoalFromText(client, post(text), null, allowAll, now);
  assert.equal(off.status, 503);
  assert.equal((await off.json()).code, "AI_UNAVAILABLE");
  const broken = await parseGoalFromText(
    client,
    post(text),
    async () => {
      throw new Error("timeout");
    },
    allowAll,
    now
  );
  assert.equal(broken.status, 503);
  assert.equal((await parseGoalFromText(client, post(text), ok, denyAll, now)).status, 429);
  const notGoal = await parseGoalFromText(client, post(text), async () => ({}), allowAll, now);
  assert.equal((await notGoal.json()).code, "NOT_A_GOAL");
});

test("GS3: the parser gets only the sentence, today's date, and the zone", async () => {
  const calls: unknown[][] = [];
  const res = await parseGoalFromText(
    db(() => null),
    post({ text: "  CS-GY 6083   HW3 due Friday ", timezone: "America/New_York", current }),
    async (...args) => {
      calls.push(args);
      return parsed;
    },
    allowAll,
    now
  );
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [
    ["CS-GY 6083 HW3 due Friday", "2026-11-02 (Monday)", "America/New_York"],
  ]);
  const data = await res.json();
  assert.equal(data.source, "ai");
  assert.equal(data.draft.course_code, "CS-GY 6083");
  assert.ok(data.filled.includes("availability"));
  assert.ok(Array.isArray(data.issues));
});
