import { createClient } from "@/lib/supabase/server";
import { draftConnectionRequest } from "@/lib/ai/draft-request";

// Smart Connect: draft (never send) a connection request for a matched partner.
export async function POST(request: Request) {
  return draftConnectionRequest(await createClient(), request);
}
