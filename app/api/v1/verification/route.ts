import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { createMailer } from "@/lib/verification/mailer";
import {
  appBaseUrl,
  getVerificationStatus,
  requestVerification,
  reply,
  supabaseVerificationStore,
  type Viewer,
} from "@/lib/verification/http";

// US-20 — the viewer comes from the session cookie; storage writes use the
// service-role client because students must never write their own verification.
async function viewer(): Promise<Viewer> {
  const db = await createClient();
  const { data, error } = await db.auth.getUser();
  return !error && data.user ? { id: data.user.id, email: data.user.email } : null;
}

function store() {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return supabaseVerificationStore(createAdminClient());
}

const notConfigured = () =>
  reply(
    {
      error: "Student verification is not configured on this server (missing service-role key).",
      code: "VERIFICATION_UNAVAILABLE",
    },
    503
  );

export async function GET() {
  const user = await viewer();
  if (!user) return reply({ error: "Sign in to view your verification status." }, 401);
  const verificationStore = store();
  if (!verificationStore) return notConfigured();
  return getVerificationStatus(user, verificationStore);
}

export async function POST(request: Request) {
  const user = await viewer();
  if (!user) return reply({ error: "Sign in to verify your student email." }, 401);
  const verificationStore = store();
  if (!verificationStore) return notConfigured();
  return requestVerification(user, request, {
    store: verificationStore,
    mailer: createMailer(),
    baseUrl: appBaseUrl(request),
  });
}
