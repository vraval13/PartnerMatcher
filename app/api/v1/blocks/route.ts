import { createClient } from "@/lib/supabase/server";
import { blockUser, listBlockedUsers } from "@/lib/safety/http";

export async function GET() {
  return listBlockedUsers(await createClient());
}

export async function POST(req: Request) {
  return blockUser(await createClient(), req);
}
