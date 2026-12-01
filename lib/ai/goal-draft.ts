/**
 * Client-safe helpers for the one-sentence goal assistant (see ./goal-parser.ts).
 *
 * mergeDraft() is shared by the server (to report validation issues) and the
 * Partners form (to fill itself in), so both see exactly the same merged goal.
 */
import type { GoalInput } from "../matching/engine";
import type {
  LocationPreference,
  MatchingCategory,
  ProficiencyLevel,
} from "../matching/information";

export type DraftSlot = { weekday: number; start_time: string; end_time: string };

export type GoalDraft = {
  category: MatchingCategory;
  mode: "course" | "assignment" | null;
  subject_or_skill: string | null;
  proficiency_level: ProficiencyLevel | null;
  institution: string | null;
  course_code: string | null;
  topic: string | null;
  assignment_id: string | null;
  due_date: string | null;
  exam_date: string | null;
  prep_start: string | null;
  prep_end: string | null;
  timezone: string | null;
  location_preference: LocationPreference | null;
  location: string | null;
  availability: DraftSlot[];
};

export const DRAFT_FIELD_LABELS: Record<keyof GoalDraft, string> = {
  category: "Category",
  mode: "Goal type",
  subject_or_skill: "Subject",
  proficiency_level: "Level",
  institution: "Institution",
  course_code: "Course code",
  topic: "Topic",
  assignment_id: "Assignment",
  due_date: "Due date",
  exam_date: "Exam date",
  prep_start: "Prep start",
  prep_end: "Prep end",
  timezone: "Timezone",
  location_preference: "Location",
  location: "Meeting place",
  availability: "Availability",
};

/** Which draft fields the sentence actually provided. */
export function filledFields(draft: GoalDraft): (keyof GoalDraft)[] {
  return (Object.keys(DRAFT_FIELD_LABELS) as (keyof GoalDraft)[]).filter((key) => {
    const value = draft[key];
    return Array.isArray(value) ? value.length > 0 : value !== null && value !== "";
  });
}

/**
 * Apply a draft over the current form. Values the sentence provided win;
 * anything it left out keeps the student's current value. Fields that do not
 * apply to the drafted category are cleared, as the category switch does.
 */
export function mergeDraft(draft: GoalDraft, current: GoalInput): GoalInput {
  const course = draft.category === "course";
  const assignment = course && draft.mode === "assignment";
  const exam = draft.category === "exam_prep";
  const timezone = draft.timezone ?? current.timezone;
  return {
    ...current,
    information_version: 2,
    category: draft.category,
    mode: course ? (draft.mode ?? "course") : null,
    subject_or_skill: draft.subject_or_skill ?? current.subject_or_skill,
    proficiency_level: draft.proficiency_level ?? current.proficiency_level,
    institution: course ? (draft.institution ?? current.institution) : null,
    course_code: course ? (draft.course_code ?? current.course_code) : null,
    topic: course ? (draft.topic ?? current.topic) : null,
    topic_tags: [],
    assignment_id: assignment ? (draft.assignment_id ?? current.assignment_id) : null,
    due_date: assignment ? (draft.due_date ?? current.due_date) : null,
    exam_date: exam ? (draft.exam_date ?? current.exam_date ?? null) : null,
    prep_start: exam ? (draft.prep_start ?? current.prep_start ?? null) : null,
    prep_end: exam ? (draft.prep_end ?? current.prep_end ?? null) : null,
    timezone,
    location_preference: draft.location_preference ?? current.location_preference,
    location: draft.location ?? current.location,
    availability: draft.availability.length
      ? draft.availability.map((slot) => ({ ...slot, timezone }))
      : current.availability,
  };
}
