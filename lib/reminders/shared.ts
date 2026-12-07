/**
 * US-29 — shapes shared by the reminder API, the cron route and the UI.
 */

/** Lead times offered in the UI; mirrors the CHECK on reminder_lead_minutes. */
export const LEAD_MINUTE_CHOICES = [10, 15, 30, 60, 120, 1440] as const;

export type LeadMinutes = (typeof LEAD_MINUTE_CHOICES)[number];

/** What a student with no preferences row gets: reminded an hour ahead. */
export const DEFAULT_PREFERENCES: NotificationPreferences = {
  session_reminders: true,
  reminder_lead_minutes: 60,
};

export type NotificationPreferences = {
  session_reminders: boolean;
  reminder_lead_minutes: LeadMinutes;
};

export function leadLabel(minutes: number): string {
  if (minutes >= 1440) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"} before`;
  if (minutes >= 60) return `${minutes / 60} hour${minutes === 60 ? "" : "s"} before`;
  return `${minutes} minutes before`;
}

export function isLeadMinutes(value: unknown): value is LeadMinutes {
  return LEAD_MINUTE_CHOICES.includes(value as LeadMinutes);
}

/** The counts dispatch_session_reminders() returns, one run at a time. */
export type DispatchResult = {
  reminders: number;
  partner: number;
  group: number;
  now: string;
};

/** A scheduled group study session, as the /groups pages see it. */
export type GroupMeeting = {
  id: string;
  group_id: string;
  topic: string | null;
  scheduled_start: string;
  scheduled_end: string;
  duration_minutes: number;
  created_by: string;
  host_name: string | null;
  cancelled_at: string | null;
  is_past: boolean;
  /** The viewer scheduled it, or owns the group (AC 3). */
  can_manage: boolean;
  meeting_path: string;
};

export function durationMinutes(start: string, end: string): number {
  return Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 60_000));
}
