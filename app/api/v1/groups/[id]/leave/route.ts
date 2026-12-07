import { createClient } from "@/lib/supabase/server";
import { leaveGroup } from "@/lib/groups/http";

type Context = { params: Promise<{ id: string }> };

export async function POST(_req: Request, context: Context) {
  const { id } = await context.params;
  return leaveGroup(await createClient(), id);
}
