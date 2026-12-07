import { createClient } from "@/lib/supabase/server";
import { listGroupChats } from "@/lib/groups/http";

export async function GET() {
  return listGroupChats(await createClient());
}
