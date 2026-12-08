import { createClient } from "@/lib/supabase/server";
import { resolveReport } from "@/lib/safety/http";

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return resolveReport(await createClient(), id, req);
}
