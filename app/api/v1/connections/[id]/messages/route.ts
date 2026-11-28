import { createClient } from "@/lib/supabase/server";
import { getThread, sendMessage } from "@/lib/chat/http";

type Context = { params: Promise<{ id: string }> };

export async function GET(req: Request, context: Context) {
  const { id } = await context.params;
  return getThread(await createClient(), id, new URL(req.url));
}

export async function POST(req: Request, context: Context) {
  const { id } = await context.params;
  return sendMessage(await createClient(), id, req);
}
