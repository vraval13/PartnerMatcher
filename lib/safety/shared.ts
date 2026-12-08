/** US-30 — types and constants shared by the safety handlers and the UI. */

export const REPORT_REASONS = [
  { value: "harassment", label: "Harassment or bullying" },
  { value: "inappropriate_content", label: "Inappropriate messages or content" },
  { value: "spam", label: "Spam or advertising" },
  { value: "impersonation", label: "Impersonation or fake profile" },
  { value: "safety", label: "Safety concern" },
  { value: "other", label: "Something else" },
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number]["value"];

export const MAX_REPORT_DESCRIPTION = 1000;

export type BlockedUser = {
  user_id: string;
  display_name: string | null;
  blocked_at: string;
  profile?: {
    full_name: string | null;
    university: string | null;
    major: string | null;
  };
};

export type AdminReport = {
  id: string;
  reporter_id: string;
  reporter_name: string | null;
  reported_id: string;
  reported_name: string | null;
  reason: ReportReason;
  description: string | null;
  evidence: { id: string; sender_id: string; kind: string; body: string; created_at: string }[];
  status: "open" | "reviewed" | "dismissed";
  created_at: string;
  updated_at: string;
  reviewed_at: string | null;
  reports_against: number;
};
