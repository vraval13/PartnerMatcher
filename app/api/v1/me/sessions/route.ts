import { listStudySessions } from "@/lib/sessions/http";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: Request) {
  return listStudySessions(await createClient(), request);
}
