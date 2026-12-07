import { createClient } from "@/lib/supabase/server";
import { createGroupCallToken } from "@/lib/groups/call";

type Context = { params: Promise<{ id: string }> };

export async function POST(req: Request, context: Context) {
  const { id } = await context.params;
  return createGroupCallToken(await createClient(), id, req);
}
