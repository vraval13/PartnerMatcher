import { createClient } from "@/lib/supabase/server";
import { getGroupThread, sendGroupMessage } from "@/lib/groups/http";

type Context = { params: Promise<{ id: string }> };

export async function GET(req: Request, context: Context) {
  const { id } = await context.params;
  return getGroupThread(await createClient(), id, new URL(req.url));
}

export async function POST(req: Request, context: Context) {
  const { id } = await context.params;
  return sendGroupMessage(await createClient(), id, req);
}
