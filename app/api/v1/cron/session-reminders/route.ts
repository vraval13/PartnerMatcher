import { connection } from "next/server";
import { dispatchSessionReminders } from "@/lib/reminders/dispatch";

/**
 * US-29 AC 1 — the scheduler's entry point. Vercel Cron calls this with
 * `Authorization: Bearer $CRON_SECRET` (see vercel.json); any other caller is
 * turned away. Never prerendered: it must read the request's own headers.
 */
export async function GET(request: Request) {
  await connection();
  return dispatchSessionReminders(request);
}

/** POST is accepted so the job can also be triggered by hand or by pg_cron. */
export async function POST(request: Request) {
  return dispatchSessionReminders(request);
}
