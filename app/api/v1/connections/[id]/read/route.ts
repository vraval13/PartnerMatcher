import { createClient } from "@/lib/supabase/server";
import { markThreadRead } from "@/lib/chat/http";

type Context = { params: Promise<{ id: string }> };

export async function POST(_req: Request, context: Context) {
  const { id } = await context.params;
  return markThreadRead(await createClient(), id);
}
