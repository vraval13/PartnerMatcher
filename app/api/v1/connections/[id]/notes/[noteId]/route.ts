import { createClient } from "@/lib/supabase/server";
import { deleteNote } from "@/lib/ai/session-notes";

type Context = { params: Promise<{ id: string; noteId: string }> };

export async function DELETE(_req: Request, context: Context) {
  const { id, noteId } = await context.params;
  return deleteNote(await createClient(), id, noteId);
}
