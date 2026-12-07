export const outcomeLabels = {
  unreported: "Awaiting reports",
  awaiting_other: "Waiting for a report",
  completed: "Completed",
  needs_verification: "Needs verification",
  not_completed: "Did not take place",
} as const;

export type OutcomeStatus = keyof typeof outcomeLabels;

export type SessionExperienceStatus = "scheduled" | "active" | "ended";

/** Derive the user-facing phase without persisting a value that can become stale. */
export function getSessionExperienceStatus(
  start: string,
  end: string,
  now = Date.now()
): SessionExperienceStatus {
  if (now < Date.parse(start)) return "scheduled";
  if (now < Date.parse(end)) return "active";
  return "ended";
}

export type SessionOutcome = {
  id: string;
  happened: boolean;
  submitted_at: string;
};

export type StudySession = {
  id: string;
  /** The accepted request this session came from; also its meeting room. */
  request_id: string;
  topic: string | null;
  partner_name: string | null;
  proposed_start: string;
  proposed_end: string;
  duration_minutes: number;
  outcome_status: OutcomeStatus;
  my_outcome: SessionOutcome | null;
  can_report: boolean;
  /** US-29: a cancelled session reminds nobody and reports nothing (AC 3). */
  cancelled_at: string | null;
  rescheduled_at: string | null;
  /** Both true while the session is live and still ahead of us (AC 3). */
  can_reschedule: boolean;
  can_cancel: boolean;
  /** Where the online meeting is (AC 2), null once the session is over. */
  meeting_path: string | null;
  /** When this student's reminder for the current start time went out (AC 1). */
  reminder_sent_at: string | null;
};

export type SessionPage = { sessions: StudySession[]; next_cursor: string | null };
