import { createClient } from "@/lib/supabase/server";
import { listConversations } from "@/lib/chat/http";

export async function GET() {
  return listConversations(await createClient());
}
