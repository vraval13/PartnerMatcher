import { cancelStudySession, getStudySession, rescheduleStudySession } from "@/lib/sessions/http";
import { createClient } from "@/lib/supabase/server";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  return getStudySession(await createClient(), (await params).id);
}

/** US-29 AC 3 — move the session; the other participant is notified. */
export async function PATCH(request: Request, { params }: Context) {
  return rescheduleStudySession(await createClient(), (await params).id, request);
}

/** US-29 AC 3 — cancel it, which also stops its reminders. */
export async function DELETE(_request: Request, { params }: Context) {
  return cancelStudySession(await createClient(), (await params).id);
}
