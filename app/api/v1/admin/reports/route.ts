import { createClient } from "@/lib/supabase/server";
import { listReports } from "@/lib/safety/http";

export async function GET(req: Request) {
  return listReports(await createClient(), new URL(req.url));
}
