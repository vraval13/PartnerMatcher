import { createClient } from "@/lib/supabase/server";
import { markGroupRead } from "@/lib/groups/http";

type Context = { params: Promise<{ id: string }> };

export async function POST(_req: Request, context: Context) {
  const { id } = await context.params;
  return markGroupRead(await createClient(), id);
}
