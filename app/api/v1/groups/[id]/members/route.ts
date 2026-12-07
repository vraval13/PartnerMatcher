import { createClient } from "@/lib/supabase/server";
import { getGroupMembers, removeGroupMember } from "@/lib/groups/http";

type Context = { params: Promise<{ id: string }> };

export async function GET(_req: Request, context: Context) {
  const { id } = await context.params;
  return getGroupMembers(await createClient(), id);
}

/** Owner-only: revokes the member's chat and video access for this group. */
export async function DELETE(req: Request, context: Context) {
  const { id } = await context.params;
  return removeGroupMember(await createClient(), id, req);
}
