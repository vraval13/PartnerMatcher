import { createClient } from "@/lib/supabase/server";
import { listGroupMeetings, scheduleGroupMeeting } from "@/lib/groups/meetings";

type Context = { params: Promise<{ id: string }> };

/** US-29 — the group's scheduled study sessions. Members only. */
export async function GET(_req: Request, context: Context) {
  const { id } = await context.params;
  return listGroupMeetings(await createClient(), id);
}

export async function POST(req: Request, context: Context) {
  const { id } = await context.params;
  return scheduleGroupMeeting(await createClient(), id, req);
}
