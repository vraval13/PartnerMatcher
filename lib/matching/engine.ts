import { Temporal } from "@js-temporal/polyfill";
import {
  validateMatchingInformation,
  type LocationPreference,
  type MatchingCategory,
  type ProficiencyLevel,
} from "./information";
import { topicSimilarity } from "./topic-tags";

export type Slot = {
  weekday: number;
  start_time: string;
  end_time: string;
  timezone: string;
};
export type GoalInput = {
  information_version?: 1 | 2;
  category?: MatchingCategory | null;
  subject_or_skill?: string | null;
  proficiency_level?: ProficiencyLevel | null;
  mode: "course" | "assignment" | null;
  display_name: string;
  institution: string | null;
  course_code: string | null;
  topic: string | null;
  /** Normalized concept tags for course-topic goals (AI or keyword generated). */
  topic_tags?: string[];
  assignment_id: string | null;
  due_date: string | null;
  exam_date?: string | null;
  prep_start?: string | null;
  prep_end?: string | null;
  timezone: string;
  location_preference: LocationPreference;
  location: string;
  is_listed: boolean;
  availability: Slot[];
};
export type Goal = GoalInput & {
  id: string;
  user_id: string;
  archived_at: string | null;
};
export type ScoringConfig = {
  version: string;
  urgency: { within_days: number; multiplier: number }[];
};
// Proposed urgency bands; team approval is still required. Weights follow Sprint 2.
export const DEFAULT_CONFIG: ScoringConfig = {
  version: "category-aware-v2-proposed-urgency",
  urgency: [
    { within_days: 2, multiplier: 1.2 },
    { within_days: 7, multiplier: 1.1 },
  ],
};
export const WEIGHTS = { topic: 0.4, availability: 0.35, location: 0.25 };
export const PRACTICE_WEIGHTS = { topic: 0.25, availability: 0.5, location: 0.25 };
export class ValidationError extends Error {}
export class TimezoneValidationError extends ValidationError {
  readonly code = "INVALID_TIMEZONE";
  readonly field_errors = [
    {
      field: "timezone",
      code: "INVALID_VALUE" as const,
      message: "Use a supported IANA timezone such as America/New_York or UTC.",
    },
  ];

  constructor() {
    super("Use a supported IANA timezone such as America/New_York or UTC.");
    this.name = "TimezoneValidationError";
  }
}
export function normalized(value: string | null | undefined) {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function hasCompatibleScope(query: GoalInput, candidate: GoalInput) {
  if (
    query.information_version === 2 &&
    (query.category === "exam_prep" || query.category === "skill_practice")
  ) {
    return (
      candidate.information_version === 2 &&
      candidate.category === query.category &&
      normalized(candidate.subject_or_skill) === normalized(query.subject_or_skill) &&
      (query.category !== "exam_prep" || candidate.exam_date === query.exam_date)
    );
  }

  if (
    candidate.mode !== query.mode ||
    normalized(candidate.institution) !== normalized(query.institution) ||
    normalized(candidate.course_code) !== normalized(query.course_code)
  )
    return false;

  return query.mode === "assignment"
    ? candidate.assignment_id === query.assignment_id
    : topicMatch(query, candidate) !== null;
}

/**
 * Course-topic relationship between two goals in the same course:
 * "exact" when the normalized topics are equal, "related" when they share at
 * least one topic tag, otherwise null (not compatible).
 */
export function topicMatch(query: GoalInput, candidate: GoalInput) {
  if (normalized(candidate.topic) === normalized(query.topic))
    return { kind: "exact" as const, score: 100, shared_tags: [] as string[] };
  const { score, shared } = topicSimilarity(query.topic_tags, candidate.topic_tags);
  if (!shared.length) return null;
  // Related topics score 40–95 by tag overlap, so an exact topic always ranks higher.
  return { kind: "related" as const, score: Math.round(40 + 55 * score), shared_tags: shared };
}
function text(value: unknown, name: string, max: number, required = true): string {
  if (typeof value !== "string" || value.length > max || (required && !value.trim()))
    throw new ValidationError(`Invalid ${name}.`);
  return value.trim();
}
export function validZone(value: string) {
  // Temporal accepts fixed offsets, but PostgreSQL pg_timezone_names does not.
  if (/^[+-]\d{2}:\d{2}$/.test(value.trim())) return false;
  try {
    Temporal.Now.zonedDateTimeISO(value);
    return true;
  } catch {
    return false;
  }
}
function validDate(value: string) {
  try {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Temporal.PlainDate.from(value).toString() === value;
  } catch {
    return false;
  }
}
export function validatePrepWindow(raw: Record<string, unknown>) {
  const { exam_date, prep_start, prep_end } = raw;
  if (
    typeof exam_date !== "string" ||
    !validDate(exam_date) ||
    typeof prep_start !== "string" ||
    !validDate(prep_start) ||
    typeof prep_end !== "string" ||
    !validDate(prep_end)
  ) {
    throw new ValidationError(
      "Enter a valid exam date, preparation start date, and preparation end date."
    );
  }
  if (prep_start > prep_end || prep_end > exam_date) {
    throw new ValidationError(
      "Preparation must start on or before its end date and end on or before the exam date."
    );
  }
  if (Temporal.PlainDate.from(exam_date).since(Temporal.PlainDate.from(prep_start)).days > 366) {
    throw new ValidationError("Preparation must start within 366 days of the exam.");
  }
  return { exam_date, prep_start, prep_end };
}

export function validateGoal(raw: unknown, asOf = new Date()): GoalInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new ValidationError("A goal object is required.");
  const v = raw as Record<string, unknown>;
  if (
    v.information_version !== undefined &&
    v.information_version !== 1 &&
    v.information_version !== 2
  )
    throw new ValidationError("Invalid matching information version.");
  const isVersion2 = v.information_version === 2;
  const information = isVersion2 ? validateMatchingInformation(v) : null;
  if (isVersion2 && information && information.category !== "course") {
    const timezone = text(v.timezone, "timezone", 80);
    if (!validZone(timezone)) throw new TimezoneValidationError();
    const location = text(v.location ?? "", "location", 120, false);
    if (typeof v.is_listed !== "boolean")
      throw new ValidationError("Choose whether to list this goal.");
    const availability = validateAvailability(v.availability);
    return {
      ...information,
      ...(information.category === "exam_prep" ? validatePrepWindow(v) : {}),
      mode: null,
      display_name: text(v.display_name, "display name", 100),
      institution: null,
      course_code: null,
      topic: null,
      assignment_id: null,
      due_date: null,
      timezone,
      location_preference: information.location_preference,
      location,
      is_listed: v.is_listed,
      availability,
    };
  }
  if (v.mode !== "course" && v.mode !== "assignment")
    throw new ValidationError("Choose course or assignment.");
  const timezone = text(v.timezone, "timezone", 80);
  if (!validZone(timezone)) throw new TimezoneValidationError();
  const today = Temporal.Instant.from(asOf.toISOString())
    .toZonedDateTimeISO(timezone)
    .toPlainDate();
  let assignment_id: string | null = null,
    due_date: string | null = null;
  if (v.mode === "assignment") {
    assignment_id = text(v.assignment_id, "assignment ID", 100);
    due_date = text(v.due_date, "due date", 10);
    if (!validDate(due_date) || Temporal.PlainDate.compare(due_date, today) < 0)
      throw new ValidationError("Due date must be a valid date today or later.");
  } else if (v.assignment_id || v.due_date)
    throw new ValidationError("Course goals cannot contain assignment fields.");
  if (!["online", "in_person", "either"].includes(String(v.location_preference)))
    throw new ValidationError("Invalid location preference.");
  const location = text(v.location ?? "", "location", 120, false);
  if (v.location_preference === "in_person" && !location)
    throw new ValidationError("An in-person location is required.");
  if (typeof v.is_listed !== "boolean")
    throw new ValidationError("Choose whether to list this goal.");
  const availability = validateAvailability(v.availability);
  return {
    ...(information ?? {
      information_version: 1 as const,
      category: null,
      subject_or_skill: null,
      proficiency_level: null,
    }),
    mode: v.mode,
    display_name: text(v.display_name, "display name", 100),
    institution: text(v.institution, "institution", 120),
    course_code: text(v.course_code, "course code", 40),
    topic: text(v.topic, "topic", 200),
    assignment_id,
    due_date,
    timezone,
    location_preference: v.location_preference as GoalInput["location_preference"],
    location,
    is_listed: v.is_listed,
    availability,
  };
}
function validateAvailability(value: unknown): Slot[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 21)
    throw new ValidationError("Add between 1 and 21 weekly availability slots.");
  const seen = new Set<string>();
  return value.map((rawSlot: unknown) => {
    if (!rawSlot || typeof rawSlot !== "object")
      throw new ValidationError("Invalid availability slot.");
    const s = rawSlot as Record<string, unknown>;
    if (!Number.isInteger(s.weekday) || Number(s.weekday) < 0 || Number(s.weekday) > 6)
      throw new ValidationError("Invalid weekday.");
    const start = text(s.start_time, "start time", 5),
      end = text(s.end_time, "end time", 5);
    if (
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(start) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(end) ||
      start >= end
    )
      throw new ValidationError("Slots must end after they start on the same day.");
    const zone = text(s.timezone, "slot timezone", 80);
    if (!validZone(zone)) throw new ValidationError("Invalid slot timezone.");
    const key = `${s.weekday}/${start}/${end}/${zone}`;
    if (seen.has(key)) throw new ValidationError("Duplicate availability slot.");
    seen.add(key);
    return {
      weekday: Number(s.weekday),
      start_time: start,
      end_time: end,
      timezone: zone,
    };
  });
}
type Interval = [number, number];
function merge(intervals: Interval[]): Interval[] {
  const result: Interval[] = [];
  for (const interval of intervals.sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
    else result.push([...interval]);
  }
  return result;
}
function deadline(goal: GoalInput): number {
  return goal.due_date
    ? Temporal.PlainDate.from(goal.due_date).add({ days: 1 }).toZonedDateTime(goal.timezone)
        .epochMilliseconds
    : Infinity;
}
function intervals(goal: GoalInput, start: number, end: number): Interval[] {
  if (end <= start) return [];
  const out: Interval[] = [];
  for (const slot of goal.availability) {
    const first = Temporal.Instant.fromEpochMilliseconds(start)
      .toZonedDateTimeISO(slot.timezone)
      .toPlainDate();
    const last = Temporal.Instant.fromEpochMilliseconds(end - 1)
      .toZonedDateTimeISO(slot.timezone)
      .toPlainDate();
    const firstOccurrence = first.add({ days: (slot.weekday - (first.dayOfWeek - 1) + 7) % 7 });
    for (
      let date = firstOccurrence;
      Temporal.PlainDate.compare(date, last) <= 0;
      date = date.add({ days: 7 })
    ) {
      try {
        const a = date.toPlainDateTime(slot.start_time).toZonedDateTime(slot.timezone, {
          disambiguation: "reject",
        }).epochMilliseconds;
        const b = date.toPlainDateTime(slot.end_time).toZonedDateTime(slot.timezone, {
          disambiguation: "reject",
        }).epochMilliseconds;
        if (Math.min(b, end) > Math.max(a, start)) out.push([Math.max(a, start), Math.min(b, end)]);
      } catch {
        /* Skip nonexistent/ambiguous DST occurrences, never shift a student's slot. */
      }
    }
  }
  return merge(out);
}
function duration(list: Interval[]) {
  return list.reduce((sum, [a, b]) => sum + b - a, 0);
}
function intersect(a: Interval[], b: Interval[]): Interval[] {
  const result: Interval[] = [];
  let i = 0,
    j = 0;
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i][0], b[j][0]),
      end = Math.min(a[i][1], b[j][1]);
    if (end > start) result.push([start, end]);
    if (a[i][1] < b[j][1]) i++;
    else j++;
  }
  return result;
}
const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export function rankCandidates(
  query: Goal,
  candidates: Goal[],
  asOf = new Date(),
  config = DEFAULT_CONFIG
) {
  validateGoal(query, asOf);
  if (
    !config.version ||
    config.urgency.some(
      (band, i) =>
        !Number.isFinite(band.within_days) ||
        band.within_days < 0 ||
        !Number.isFinite(band.multiplier) ||
        band.multiplier < 1 ||
        (i > 0 && band.within_days <= config.urgency[i - 1].within_days)
    )
  )
    throw new ValidationError("Invalid scoring configuration.");
  const exam = query.category === "exam_prep";
  const practice = query.category === "skill_practice";
  const start = exam
    ? Math.max(
        asOf.getTime(),
        Temporal.PlainDate.from(query.prep_start!).toZonedDateTime(query.timezone).epochMilliseconds
      )
    : asOf.getTime();
  const horizon = exam
    ? Temporal.PlainDate.from(query.prep_end!).add({ days: 1 }).toZonedDateTime(query.timezone)
        .epochMilliseconds
    : start + 14 * 86400000;
  const querySlots = intervals(query, start, Math.min(horizon, deadline(query)));
  const ranked = candidates
    .flatMap((candidate) => {
      if (
        candidate.user_id === query.user_id ||
        !candidate.is_listed ||
        candidate.archived_at ||
        !hasCompatibleScope(query, candidate)
      )
        return [];
      try {
        validateGoal(candidate, asOf);
      } catch {
        return [];
      }
      const common = intersect(
        querySlots,
        intervals(candidate, start, Math.min(horizon, deadline(query), deadline(candidate)))
      );
      const overlap = duration(common);
      if (!overlap) return [];
      // Candidate eligibility already guarantees an exact course topic, assignment,
      // exam subject, or practice skill/language match — or, for course topics,
      // a related topic sharing AI tags, which scores by tag overlap. US-07 gives
      // recurring availability 50%; the remaining practice score preserves location at 25%.
      const courseTopic =
        query.mode === "course" && !exam && !practice ? topicMatch(query, candidate) : null;
      const topic = courseTopic?.score ?? 100;
      const availability = Math.min(100, (100 * overlap) / duration(querySlots));
      const location =
        query.location_preference === "either" || candidate.location_preference === "either"
          ? 100
          : query.location_preference !== candidate.location_preference
            ? 0
            : query.location_preference === "online" ||
                normalized(query.location) === normalized(candidate.location)
              ? 100
              : 0;
      const components = { topic, availability: round(availability), location };
      const weights = practice ? PRACTICE_WEIGHTS : WEIGHTS;
      const contributions = {
        topic: topic * weights.topic,
        availability: availability * weights.availability,
        location: location * weights.location,
      };
      const base_score = round(Object.values(contributions).reduce((a, b) => a + b, 0));
      const dueDate = exam ? query.exam_date : candidate.due_date;
      const days = dueDate
        ? Temporal.PlainDate.from(dueDate).since(
            Temporal.Instant.from(asOf.toISOString())
              .toZonedDateTimeISO(exam ? query.timezone : candidate.timezone)
              .toPlainDate()
          ).days
        : Infinity;
      const urgency_multiplier =
        exam || query.mode === "assignment"
          ? (config.urgency.find((b) => days <= b.within_days)?.multiplier ?? 1)
          : 1;
      return [
        {
          matched_user_id: candidate.user_id,
          candidate_goal_id: candidate.id,
          display_name: candidate.display_name,
          category: candidate.category,
          subject_or_skill: candidate.subject_or_skill,
          proficiency_level: candidate.proficiency_level,
          course_code: candidate.course_code,
          topic: exam || practice ? (candidate.subject_or_skill ?? null) : candidate.topic,
          topic_tags: courseTopic ? (candidate.topic_tags ?? []) : [],
          topic_match: courseTopic?.kind ?? ("exact" as const),
          shared_tags: courseTopic?.shared_tags ?? [],
          exam_date: candidate.exam_date ?? null,
          assignment_id: candidate.assignment_id,
          due_date: candidate.due_date,
          location_preference: candidate.location_preference,
          location: candidate.location,
          components,
          weights,
          contributions: {
            ...contributions,
            availability: round(contributions.availability),
          },
          base_score,
          urgency_multiplier,
          final_score: round(base_score * urgency_multiplier),
          overlap_minutes: round(overlap / 60000),
          overlapping_slots: common.map(([a, b]) => ({
            start: new Date(a).toISOString(),
            end: new Date(b).toISOString(),
          })),
          configuration_version: config.version,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.final_score - a.final_score || a.candidate_goal_id.localeCompare(b.candidate_goal_id)
    );
  const seen = new Set<string>();
  return ranked
    .filter((result) => {
      if (seen.has(result.matched_user_id)) return false;
      seen.add(result.matched_user_id);
      return true;
    })
    .map((result) => {
      const { matched_user_id, ...publicResult } = result;
      void matched_user_id;
      return publicResult;
    });
}
