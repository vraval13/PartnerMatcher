import { createClient } from "@/lib/supabase/server";
import { parseGoalFromText } from "@/lib/ai/goal-parser";

// Turn a one-sentence goal description into a validated form draft (never saved here).
export async function POST(request: Request) {
  return parseGoalFromText(await createClient(), request);
}
