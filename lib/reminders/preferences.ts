/**
 * US-29 AC 4 — reminder preferences.
 *
 *   GET   /api/v1/me/preferences → getNotificationPreferences
 *   PATCH /api/v1/me/preferences → updateNotificationPreferences
 *
 * A student without a row is reminded an hour before each session, so there is
 * nothing to back-fill: the first PATCH writes the row. RLS on
 * notification_preferences keeps the row private to its owner, which is what
 * stops one student from muting another's reminders.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { authUser, reply } from "../chat/http";
import {
  DEFAULT_PREFERENCES,
  isLeadMinutes,
  LEAD_MINUTE_CHOICES,
  type NotificationPreferences,
} from "./shared";

const FIELDS = "session_reminders,reminder_lead_minutes";

async function readPreferences(
  db: SupabaseClient,
  userId: string
): Promise<NotificationPreferences> {
  const { data, error } = await db
    .from("notification_preferences")
    .select(FIELDS)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return DEFAULT_PREFERENCES;
  return {
    session_reminders: data.session_reminders !== false,
    reminder_lead_minutes: isLeadMinutes(data.reminder_lead_minutes)
      ? data.reminder_lead_minutes
      : DEFAULT_PREFERENCES.reminder_lead_minutes,
  };
}

export async function getNotificationPreferences(db: SupabaseClient): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to manage your reminders." }, 401);
    return reply({
      preferences: await readPreferences(db, user.id),
      lead_choices: LEAD_MINUTE_CHOICES,
    });
  } catch {
    return reply({ error: "Unable to load your reminder settings." }, 503);
  }
}

export async function updateNotificationPreferences(
  db: SupabaseClient,
  request: Request
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to manage your reminders." }, 401);

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
    }
    const body = (payload ?? {}) as Record<string, unknown>;
    if (typeof payload !== "object" || Array.isArray(payload) || payload === null) {
      return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
    }
    if (body.session_reminders !== undefined && typeof body.session_reminders !== "boolean") {
      const message = "session_reminders must be true or false.";
      return reply(
        {
          error: message,
          code: "INVALID_INPUT",
          field_errors: [{ field: "session_reminders", message }],
        },
        422
      );
    }
    if (body.reminder_lead_minutes !== undefined && !isLeadMinutes(body.reminder_lead_minutes)) {
      const message = `Choose a lead time of ${LEAD_MINUTE_CHOICES.join(", ")} minutes.`;
      return reply(
        {
          error: message,
          code: "INVALID_INPUT",
          field_errors: [{ field: "reminder_lead_minutes", message }],
        },
        422
      );
    }
    if (body.session_reminders === undefined && body.reminder_lead_minutes === undefined) {
      return reply({ error: "Nothing to update.", code: "INVALID_INPUT" }, 422);
    }

    // Merge onto what the student has now, so a PATCH of one field keeps the
    // other — including the implicit defaults before the row exists.
    const current = await readPreferences(db, user.id);
    const next: NotificationPreferences = {
      session_reminders:
        (body.session_reminders as boolean | undefined) ?? current.session_reminders,
      reminder_lead_minutes: isLeadMinutes(body.reminder_lead_minutes)
        ? body.reminder_lead_minutes
        : current.reminder_lead_minutes,
    };

    const { data, error } = await db
      .from("notification_preferences")
      .upsert({ user_id: user.id, ...next }, { onConflict: "user_id" })
      .select(FIELDS)
      .single();
    if (error) throw error;
    return reply({ preferences: data as NotificationPreferences });
  } catch {
    return reply({ error: "Unable to save your reminder settings." }, 503);
  }
}
