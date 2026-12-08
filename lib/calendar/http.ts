/**
 * US-31 — calendar export HTTP handler.
 *
 * GET /api/v1/sessions/:id/calendar
 *   → 200  text/calendar; filename="session-<id>.ics"
 *   → 401  SIGN_IN_REQUIRED
 *   → 404  SESSION_NOT_FOUND
 *   → 503  storage error
 *
 * The UID in the generated file is deterministic (`<sessionId>@partnermatcher`),
 * so re-downloading the file and importing it again replaces the existing
 * calendar event rather than adding a duplicate (AC 4).
 *
 * When the session is cancelled the file is still returned but with
 * STATUS:CANCELLED, which causes calendar apps to show the event as
 * cancelled instead of hiding it (AC 3).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { buildIcs } from "./ics";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function ics(content: string, filename: string) {
  return new Response(content, {
    status: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}

export async function getSessionCalendar(db: SupabaseClient, sessionId: string): Promise<Response> {
  try {
    // Auth check.
    const {
      data: { user },
      error: authError,
    } = await db.auth.getUser();
    if (authError || !user) {
      return json(
        { error: "Sign in to download a calendar event.", code: "SIGN_IN_REQUIRED" },
        401
      );
    }
    const userId = user.id;

    if (!UUID.test(sessionId)) {
      return json({ error: "Study session not found.", code: "SESSION_NOT_FOUND" }, 404);
    }

    // Load the session — RLS ensures only participants get it.
    const { data: row, error: rowError } = await db
      .from("study_sessions")
      .select(
        "id,request_id,requester_id,receiver_id,session_topic,proposed_start,proposed_end,cancelled_at,rescheduled_at"
      )
      .eq("id", sessionId)
      .or(`requester_id.eq.${userId},receiver_id.eq.${userId}`)
      .maybeSingle();

    if (rowError) {
      return json(
        {
          error: "Study sessions are unavailable right now. Please try again later.",
          code: "STORAGE_ERROR",
        },
        503
      );
    }
    if (!row) {
      return json({ error: "Study session not found.", code: "SESSION_NOT_FOUND" }, 404);
    }

    // Look up the partner's name.
    const partnerId = row.requester_id === userId ? row.receiver_id : row.requester_id;
    const { data: profile } = await db
      .from("profiles")
      .select("full_name")
      .eq("user_id", partnerId)
      .maybeSingle();
    const partnerName = profile?.full_name ?? "your study partner";

    // Build a human-readable title and description.
    const topic = row.session_topic ? `${row.session_topic}` : "Study session";
    const title = `${topic} with ${partnerName}`;

    const startStr = new Date(row.proposed_start).toLocaleString("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    });
    const durationMin = Math.max(
      1,
      Math.round((Date.parse(row.proposed_end) - Date.parse(row.proposed_start)) / 60_000)
    );
    const meetUrl = row.cancelled_at
      ? null
      : `${process.env.APP_URL ?? "http://localhost:3000"}/meet/${row.request_id}`;

    const descriptionParts = [
      `Study partner: ${partnerName}`,
      `Date: ${startStr}`,
      `Duration: ${durationMin} min`,
    ];
    if (meetUrl) descriptionParts.push(`Join: ${meetUrl}`);
    if (row.rescheduled_at) descriptionParts.push("(This session was rescheduled.)");
    if (row.cancelled_at) descriptionParts.push("This session has been cancelled.");

    const content = buildIcs({
      sessionId: row.id,
      title,
      description: descriptionParts.join("\n"),
      startAt: row.proposed_start,
      endAt: row.proposed_end,
      lastModifiedAt: row.rescheduled_at ?? row.proposed_start,
      location: meetUrl ?? undefined,
      cancelled: row.cancelled_at !== null,
    });

    return ics(content, `session-${row.id}.ics`);
  } catch {
    return json(
      {
        error: "Study sessions are unavailable right now. Please try again later.",
        code: "STORAGE_ERROR",
      },
      503
    );
  }
}
