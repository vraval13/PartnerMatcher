/**
 * Describe a goal in one sentence.
 *
 * POST /api/v1/ai/parse-goal { text, timezone?, current? }
 *
 * Gemini extracts a matching-goal draft from a sentence such as
 * "I need a partner for CS-GY 6083 HW3, due Friday, free weekday evenings EST".
 * The output is treated as ordinary, untrusted user input:
 *   1. it is coerced to the GoalInput shape (types, enums, length caps),
 *   2. it is run through the existing validators (validateGoal →
 *      validateMatchingInformation in information.ts) unchanged, and
 *   3. any errors come back as `issues` so the student can fix them.
 * It is never saved from here — the student reviews the filled form and saves
 * through POST /api/v1/matching-goals, which validates again.
 *
 * Privacy: only the sentence, today's date, and a timezone are sent to Gemini.
 * The `current` form values are used for validation only and never sent.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { Temporal } from "@js-temporal/polyfill";
import { createStructuredCall, nullable } from "./gemini";
import { reply } from "../matching/http";
import {
  TimezoneValidationError,
  validateGoal,
  validZone,
  ValidationError,
  type GoalInput,
} from "../matching/engine";
import {
  LOCATION_PREFERENCES,
  MATCHING_CATEGORIES,
  MatchingInformationError,
  PROFICIENCY_LEVELS,
  type MatchingFieldError,
} from "../matching/information";
import { createRateLimiter } from "../matching/topic-tags";
import { filledFields, mergeDraft, type DraftSlot, type GoalDraft } from "./goal-draft";

export type { GoalDraft } from "./goal-draft";

export const MAX_GOAL_TEXT = 500;
const DEFAULT_ZONE = "America/New_York";

/** Anything that can turn a sentence into a raw draft. Injected in tests. */
export type GoalParser = (text: string, today: string, timezone: string) => Promise<unknown>;

/* ------------------------------- Normalization ------------------------------ */

function str(value: unknown, max: number) {
  if (typeof value !== "string") return null;
  const out = value.replace(/\s+/g, " ").trim().slice(0, max).trim();
  return out || null;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && allowed.includes(value as T) ? (value as T) : null;
}

function date(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  try {
    return Temporal.PlainDate.from(value).toString() === value ? value : null;
  } catch {
    return null;
  }
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
function time(value: unknown) {
  if (typeof value !== "string") return null;
  const padded = /^\d:\d{2}$/.test(value) ? `0${value}` : value;
  return TIME.test(padded) ? padded : null;
}

/**
 * Coerce raw model output into a GoalDraft. Unknown or malformed values become
 * null rather than being guessed; returns null when no category was found
 * (the text was not a study goal).
 */
export function normalizeDraft(raw: unknown): GoalDraft | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  const category = oneOf(v.category, MATCHING_CATEGORIES);
  if (!category) return null;

  const zone = str(v.timezone, 80);
  const timezone = zone && validZone(zone) ? zone : null;

  const seen = new Set<string>();
  const availability: DraftSlot[] = [];
  for (const slot of Array.isArray(v.availability) ? v.availability : []) {
    if (!slot || typeof slot !== "object") continue;
    const s = slot as Record<string, unknown>;
    const start = time(s.start_time);
    const end = time(s.end_time);
    if (!Number.isInteger(s.weekday) || (s.weekday as number) < 0 || (s.weekday as number) > 6)
      continue;
    if (!start || !end || start >= end) continue;
    const key = `${s.weekday}/${start}/${end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    availability.push({ weekday: s.weekday as number, start_time: start, end_time: end });
    if (availability.length === 21) break;
  }

  const course = category === "course";
  const assignment_id = course ? str(v.assignment_id, 100) : null;
  const due_date = course ? date(v.due_date) : null;
  const requestedMode = oneOf(v.mode, ["course", "assignment"] as const);
  const mode = course
    ? (requestedMode ?? (assignment_id || due_date ? "assignment" : "course"))
    : null;
  const exam = category === "exam_prep";

  return {
    category,
    mode,
    subject_or_skill: str(v.subject_or_skill, 120),
    proficiency_level: oneOf(v.proficiency_level, PROFICIENCY_LEVELS),
    institution: course ? str(v.institution, 120) : null,
    course_code: course ? str(v.course_code, 40) : null,
    topic: course ? str(v.topic, 200) : null,
    assignment_id: mode === "assignment" ? assignment_id : null,
    due_date: mode === "assignment" ? due_date : null,
    exam_date: exam ? date(v.exam_date) : null,
    prep_start: exam ? date(v.prep_start) : null,
    prep_end: exam ? date(v.prep_end) : null,
    timezone,
    location_preference: oneOf(v.location_preference, LOCATION_PREFERENCES),
    location: str(v.location, 120),
    availability,
  };
}

/**
 * Merge the draft over the student's current form exactly as the Partners
 * form does (mergeDraft), then run the existing validators unchanged —
 * validateGoal → validateMatchingInformation. Returns their field errors.
 */
export function draftIssues(
  draft: GoalDraft,
  current: Record<string, unknown> = {},
  now = new Date()
): MatchingFieldError[] {
  const base = {
    information_version: 2,
    display_name: "",
    institution: null,
    course_code: null,
    topic: null,
    assignment_id: null,
    due_date: null,
    timezone: DEFAULT_ZONE,
    location: "",
    is_listed: false,
    availability: [],
    ...current,
  } as unknown as GoalInput;
  try {
    validateGoal(mergeDraft(draft, base), now);
    return [];
  } catch (error) {
    if (error instanceof MatchingInformationError || error instanceof TimezoneValidationError)
      return [...error.field_errors];
    if (error instanceof ValidationError)
      return [{ field: "goal", code: "INVALID_VALUE", message: error.message }];
    throw error;
  }
}

/* -------------------------------- Gemini parser ------------------------------ */

const SYSTEM_PROMPT = `You turn a university student's one-sentence description of a study-partner goal into structured form fields.

Categories:
- "course": a specific course. Use mode "assignment" when a specific homework, project or lab is named (assignment_id is its short label, e.g. "HW3"), otherwise mode "course" with a topic.
- "exam_prep": preparing for a specific exam. exam_date is the exam day; prep_start and prep_end bound the preparation period (default prep_start to today and prep_end to the day before the exam when not stated).
- "skill_practice": practising a skill or language (e.g. Spanish conversation, LeetCode).
If the text is not about finding a study partner, set category to null.

Fields:
- subject_or_skill: the subject area (e.g. "Database Systems"), exam subject, or skill/language. Required whenever category is set.
- course_code: as written (e.g. "CS-GY 6083"). institution only when the school is named.
- Dates are YYYY-MM-DD. Resolve relative dates ("Friday", "next week", "in 3 days") against today's date; a bare weekday means its next occurrence on or after today.
- timezone is an IANA name. Map abbreviations: EST/EDT/ET → America/New_York, CST/CT → America/Chicago, MST/MT → America/Denver, PST/PDT/PT → America/Los_Angeles, GMT/BST/UK → Europe/London, IST → Asia/Kolkata, CET → Europe/Paris. Use null when no timezone is mentioned.
- availability is a list of weekly slots: weekday 0 = Monday … 6 = Sunday, 24-hour HH:MM times, start before end on the same day. Typical ranges: mornings 09:00–12:00, afternoons 13:00–17:00, evenings 18:00–21:00, nights 20:00–23:00. "Weekdays" means Monday–Friday, "weekends" Saturday–Sunday. Empty list when no times are given.
- location_preference: "online", "in_person" or "either"; location only for a named meeting place.
- proficiency_level only when stated or clearly implied.

Never invent a value the student did not give; use null instead.`;

const STRING = { type: "string" };
const DATE = { type: "string", format: "date" };
const PARSE_SCHEMA = {
  type: "object",
  properties: {
    category: nullable({ type: "string", enum: [...MATCHING_CATEGORIES] }),
    mode: nullable({ type: "string", enum: ["course", "assignment"] }),
    subject_or_skill: nullable(STRING),
    proficiency_level: nullable({ type: "string", enum: [...PROFICIENCY_LEVELS] }),
    institution: nullable(STRING),
    course_code: nullable(STRING),
    topic: nullable(STRING),
    assignment_id: nullable(STRING),
    due_date: nullable(DATE),
    exam_date: nullable(DATE),
    prep_start: nullable(DATE),
    prep_end: nullable(DATE),
    timezone: nullable(STRING),
    location_preference: nullable({ type: "string", enum: [...LOCATION_PREFERENCES] }),
    location: nullable(STRING),
    availability: {
      type: "array",
      items: {
        type: "object",
        properties: {
          weekday: { type: "integer" },
          start_time: STRING,
          end_time: STRING,
        },
        required: ["weekday", "start_time", "end_time"],
        additionalProperties: false,
      },
    },
  },
  required: [
    "category",
    "mode",
    "subject_or_skill",
    "proficiency_level",
    "institution",
    "course_code",
    "topic",
    "assignment_id",
    "due_date",
    "exam_date",
    "prep_start",
    "prep_end",
    "timezone",
    "location_preference",
    "location",
    "availability",
  ],
  additionalProperties: false,
};

export function createGeminiGoalParser(
  apiKey: string | undefined = process.env.GEMINI_API_KEY
): GoalParser | null {
  const call = createStructuredCall(apiKey, 15_000);
  if (!call) return null;
  return (text, today, timezone) =>
    call({
      system: SYSTEM_PROMPT,
      schema: PARSE_SCHEMA,
      maxTokens: 1500,
      user: `Today is ${today}. The student's browser timezone is ${timezone}.\n\nDescription: ${text}`,
    });
}

let cachedParser: GoalParser | null | undefined;
function defaultParser() {
  if (cachedParser === undefined) cachedParser = createGeminiGoalParser();
  return cachedParser;
}

/* ---------------------------------- Handler --------------------------------- */

const parseLimiter = createRateLimiter(10, 60_000);

export async function parseGoalFromText(
  db: SupabaseClient,
  request: Request,
  parser: GoalParser | null = defaultParser(),
  allow: (key: string) => boolean = parseLimiter,
  now = new Date()
) {
  try {
    const { data: auth, error: authError } = await db.auth.getUser();
    const userId = !authError && auth.user ? auth.user.id : null;
    if (!userId) return reply({ error: "Sign in to use the goal assistant." }, 401);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
    }
    const v =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const text = typeof v.text === "string" ? v.text.replace(/\s+/g, " ").trim() : "";
    if (text.length < 8 || text.length > MAX_GOAL_TEXT) {
      const message = `Describe your goal in 8 to ${MAX_GOAL_TEXT} characters.`;
      return reply(
        { error: message, code: "INVALID_TEXT", field_errors: [{ field: "text", message }] },
        422
      );
    }
    const zone =
      typeof v.timezone === "string" && validZone(v.timezone) ? v.timezone : DEFAULT_ZONE;

    if (!parser)
      return reply(
        {
          error: "The goal assistant is not configured on this server. Fill in the form below.",
          code: "AI_UNAVAILABLE",
        },
        503
      );
    if (!allow(userId))
      return reply(
        { error: "Too many requests. Wait a minute and try again.", code: "RATE_LIMITED" },
        429
      );

    const today = Temporal.Instant.from(now.toISOString()).toZonedDateTimeISO(zone).toPlainDate();
    let raw: unknown;
    try {
      const weekday = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "long" }).format(
        now
      );
      raw = await parser(text, `${today.toString()} (${weekday})`, zone);
    } catch {
      return reply(
        {
          error: "The goal assistant is unavailable right now. Fill in the form below.",
          code: "AI_UNAVAILABLE",
        },
        503
      );
    }
    const draft = normalizeDraft(raw);
    if (!draft)
      return reply(
        {
          error:
            "That doesn't look like a study-partner goal. Try naming a course, exam, or skill and when you're free.",
          code: "NOT_A_GOAL",
        },
        422
      );
    const current =
      v.current && typeof v.current === "object" && !Array.isArray(v.current)
        ? (v.current as Record<string, unknown>)
        : {};
    return reply({
      draft,
      filled: filledFields(draft),
      issues: draftIssues(draft, current, now),
      source: "ai",
    });
  } catch {
    return reply({ error: "The goal assistant is unavailable right now." }, 503);
  }
}
