import { createClient } from "@/lib/supabase/server";
import { handleAgentRequest } from "@/lib/agent/http";

// Study Buddy: an agentic loop over PartnerMatcher's own tools, streamed as NDJSON.
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleAgentRequest(await createClient(), request);
}
