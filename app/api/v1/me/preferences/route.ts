import { createClient } from "@/lib/supabase/server";
import {
  getNotificationPreferences,
  updateNotificationPreferences,
} from "@/lib/reminders/preferences";

/** US-29 AC 4 — the student's own reminder switch and lead time. */
export async function GET() {
  return getNotificationPreferences(await createClient());
}

export async function PATCH(request: Request) {
  return updateNotificationPreferences(await createClient(), request);
}
