import { createAdminClient } from "@/lib/supabase/admin";
import { confirmVerification, reply, supabaseVerificationStore } from "@/lib/verification/http";

// US-20 AC2 — the single-use token identifies the account, so the link works
// even when it is opened on a device that isn't signed in.
export async function POST(request: Request) {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY)
    return reply(
      {
        error: "Student verification is not configured on this server (missing service-role key).",
        code: "VERIFICATION_UNAVAILABLE",
      },
      503
    );
  return confirmVerification(request, { store: supabaseVerificationStore(createAdminClient()) });
}
