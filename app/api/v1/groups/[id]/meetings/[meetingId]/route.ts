import { createClient } from "@/lib/supabase/server";
import { cancelGroupMeeting, updateGroupMeeting } from "@/lib/groups/meetings";

type Context = { params: Promise<{ id: string; meetingId: string }> };

/** US-29 AC 3 — move a group study session; the host or the group's owner. */
export async function PATCH(req: Request, context: Context) {
  const { id, meetingId } = await context.params;
  return updateGroupMeeting(await createClient(), id, meetingId, req);
}

/** US-29 AC 3 — cancel it, so no outdated reminder is sent. */
export async function DELETE(_req: Request, context: Context) {
  const { id, meetingId } = await context.params;
  return cancelGroupMeeting(await createClient(), id, meetingId);
}
