export const outcomeLabels = {
  unreported: "Awaiting reports",
  awaiting_other: "Waiting for a report",
  completed: "Completed",
  needs_verification: "Needs verification",
  not_completed: "Did not take place",
} as const;

export type OutcomeStatus = keyof typeof outcomeLabels;

export type SessionOutcome = {
  id: string;
  happened: boolean;
  submitted_at: string;
};

export type StudySession = {
  id: string;
  topic: string | null;
  partner_name: string | null;
  proposed_start: string;
  proposed_end: string;
  outcome_status: OutcomeStatus;
  my_outcome: SessionOutcome | null;
  can_report: boolean;
};

export type SessionPage = { sessions: StudySession[]; next_cursor: string | null };
