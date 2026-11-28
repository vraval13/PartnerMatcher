import { createClient } from "@/lib/supabase/server";
import { createCallToken } from "@/lib/chat/call";

type Context = { params: Promise<{ id: string }> };

export async function POST(req: Request, context: Context) {
  const { id } = await context.params;
  return createCallToken(await createClient(), id, req);
}
