import { createClient } from "@/lib/supabase/server";
import { suggestTopicTags } from "@/lib/matching/http";

// Preview AI topic tags for a course topic before the goal is saved.
export async function POST(request: Request) {
  return suggestTopicTags(await createClient(), request);
}
