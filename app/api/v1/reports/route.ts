import { createClient } from "@/lib/supabase/server";
import { submitReport } from "@/lib/safety/http";

export async function POST(req: Request) {
  return submitReport(await createClient(), req);
}
