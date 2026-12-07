/**
 * US-29 AC 1 — the reminder dispatcher's entry point.
 *
 *   GET|POST /api/v1/cron/session-reminders → dispatchSessionReminders
 *
 * All of the work happens in public.dispatch_session_reminders(), which is
 * SECURITY DEFINER and revoked from anon/authenticated: writing a notification
 * for another student is not something a signed-in session may do. This route
 * is the only caller, so it has to prove it is the scheduler and not a visitor:
 *
 *   Authorization: Bearer $CRON_SECRET
 *
 * which is the header Vercel Cron sends. Without CRON_SECRET configured the
 * route refuses to run at all rather than dispatching unauthenticated.
 *
 * The function is idempotent (one reminder per student, session and start
 * time), so running it late, twice, or from a second scheduler is harmless.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "../supabase/admin";
import type { DispatchResult } from "./shared";

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

/** Constant-time compare over digests, so neither value's length leaks. */
function matches(given: string, expected: string) {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function presentedSecret(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(header);
  return bearer ? bearer[1].trim() : null;
}

export type DispatchDeps = {
  /** Service-role client; injected in tests. */
  client?: () => SupabaseClient;
  secret?: string | undefined;
};

export async function dispatchSessionReminders(
  request: Request,
  deps: DispatchDeps = {}
): Promise<Response> {
  const secret = deps.secret ?? process.env.CRON_SECRET;
  if (!secret) {
    return reply(
      {
        error: "Session reminders are not configured on this deployment.",
        code: "CRON_NOT_CONFIGURED",
      },
      503
    );
  }

  const given = presentedSecret(request);
  if (!given || !matches(given, secret)) {
    return reply({ error: "Not authorized.", code: "UNAUTHORIZED" }, 401);
  }

  try {
    const db = (deps.client ?? createAdminClient)();
    const { data, error } = await db.rpc("dispatch_session_reminders");
    if (error) throw error;
    const result = (data ?? { reminders: 0, partner: 0, group: 0 }) as DispatchResult;
    return reply({
      reminders: Number(result.reminders) || 0,
      partner: Number(result.partner) || 0,
      group: Number(result.group) || 0,
      now: result.now ?? new Date().toISOString(),
    });
  } catch {
    return reply({ error: "Unable to dispatch session reminders.", code: "DISPATCH_FAILED" }, 503);
  }
}
