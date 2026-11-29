import { submitSessionOutcome } from "@/lib/sessions/http";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return submitSessionOutcome(await createClient(), (await params).id, request);
}
