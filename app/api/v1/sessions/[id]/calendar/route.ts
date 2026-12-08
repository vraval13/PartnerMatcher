import { getSessionCalendar } from "@/lib/calendar/http";
import { createClient } from "@/lib/supabase/server";

type Context = { params: Promise<{ id: string }> };

/** US-31 — download the session as a standard .ics calendar event. */
export async function GET(_request: Request, { params }: Context) {
  return getSessionCalendar(await createClient(), (await params).id);
}
