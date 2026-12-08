import { createClient } from "@/lib/supabase/server";
import { unblockUser } from "@/lib/safety/http";

export async function DELETE(_req: Request, context: { params: Promise<{ userId: string }> }) {
  const { userId } = await context.params;
  return unblockUser(await createClient(), userId);
}
