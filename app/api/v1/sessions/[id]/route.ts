import { getStudySession } from "@/lib/sessions/http";
import { createClient } from "@/lib/supabase/server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return getStudySession(await createClient(), (await params).id);
}
