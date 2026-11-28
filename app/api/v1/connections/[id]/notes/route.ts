import { createClient } from "@/lib/supabase/server";
import { generateNotes, listNotes } from "@/lib/ai/session-notes";

type Context = { params: Promise<{ id: string }> };

export async function GET(_req: Request, context: Context) {
  const { id } = await context.params;
  return listNotes(await createClient(), id);
}

// Summarise the session with Gemini and save the notes for both partners.
export async function POST(req: Request, context: Context) {
  const { id } = await context.params;
  return generateNotes(await createClient(), id, req);
}
