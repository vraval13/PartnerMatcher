import type { SupabaseClient } from "@supabase/supabase-js";
import {
  outcomeLabels,
  type SessionOutcome,
  type OutcomeStatus,
  type StudySession,
  type SessionPage,
} from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// One literal, so supabase-js can still infer the row shape from it.
const selection =
  "id,request_id,requester_id,receiver_id,session_topic,proposed_start,proposed_end,outcome_status,cancelled_at,rescheduled_at,session_outcomes(id,happened,submitted_at)";

type SessionRow = {
  id: string;
  request_id: string;
  requester_id: string;
  receiver_id: string;
  session_topic: string | null;
  proposed_start: string;
  proposed_end: string;
  outcome_status: OutcomeStatus;
  cancelled_at: string | null;
  rescheduled_at: string | null;
  session_outcomes: SessionOutcome[];
};

const outcomeErrors = {
  SIGN_IN_REQUIRED: [401, "Sign in to report a session outcome."],
  INVALID_OUTCOME: [422, "Choose whether the session took place."],
  SESSION_NOT_FOUND: [404, "Study session not found."],
  SESSION_NOT_ENDED: [409, "You can report the outcome after the session ends."],
  OUTCOME_ALREADY_RECORDED: [409, "You already reported this session."],
  SESSION_CANCELLED: [409, "This session was cancelled."],
} as const;

/** US-29 AC 3 — errors raised by reschedule_study_session / cancel_study_session. */
const scheduleErrors = {
  SIGN_IN_REQUIRED: [401, "Sign in to manage your study sessions."],
  SESSION_NOT_FOUND: [404, "Study session not found."],
  SESSION_CANCELLED: [409, "This session was already cancelled."],
  SESSION_ENDED: [409, "This session has already ended."],
  INVALID_SCHEDULE: [422, "The session must end after it starts."],
  SCHEDULE_IN_PAST: [422, "Pick a start time in the future."],
} as const;

function reply(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function reject(code: keyof typeof outcomeErrors) {
  const [status, error] = outcomeErrors[code];
  return reply({ error, code }, status);
}

function storageError() {
  return reply({ error: "Study sessions are unavailable right now. Please try again later." }, 503);
}

function scheduleReject(code: keyof typeof scheduleErrors, field?: string) {
  const [status, error] = scheduleErrors[code];
  return reply(
    { error, code, ...(field ? { field_errors: [{ field, message: error }] } : {}) },
    status
  );
}

function scheduleError(error: { message?: string; code?: string } | null) {
  const text = `${error?.message ?? ""} ${error?.code ?? ""}`.toUpperCase();
  for (const code of Object.keys(scheduleErrors) as (keyof typeof scheduleErrors)[]) {
    if (text.includes(code)) return scheduleReject(code);
  }
  return storageError();
}

async function currentUser(db: SupabaseClient) {
  const { data, error } = await db.auth.getUser();
  return error ? null : (data.user?.id ?? null);
}

function partnerId(row: SessionRow, userId: string) {
  return row.requester_id === userId ? row.receiver_id : row.requester_id;
}

async function publicSessions(db: SupabaseClient, rows: SessionRow[], userId: string) {
  const ids = [...new Set(rows.map((row) => partnerId(row, userId)))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data } = await db.from("profiles").select("user_id,full_name").in("user_id", ids);
    for (const profile of data ?? []) {
      if (profile.full_name) names.set(profile.user_id, profile.full_name);
    }
  }

  // US-29 AC 1 — the viewer's own reminder for each session's current start
  // time. RLS on session_reminders keeps this to their own log; there is no FK
  // to embed through, because the log covers partner and group sessions alike.
  const reminders = new Map<string, string>();
  if (rows.length) {
    const { data } = await db
      .from("session_reminders")
      .select("session_id,starts_at,sent_at")
      .eq("session_kind", "partner")
      .in(
        "session_id",
        rows.map((row) => row.id)
      );
    for (const row of data ?? []) {
      reminders.set(`${row.session_id}|${Date.parse(row.starts_at)}`, row.sent_at);
    }
  }

  const now = Date.now();
  return rows.map((row): StudySession => {
    const mine = row.session_outcomes[0] ?? null;
    const cancelled = row.cancelled_at !== null;
    const ended = Date.parse(row.proposed_end) <= now;
    return {
      id: row.id,
      request_id: row.request_id,
      topic: row.session_topic,
      partner_name: names.get(partnerId(row, userId)) ?? null,
      proposed_start: row.proposed_start,
      proposed_end: row.proposed_end,
      duration_minutes: Math.max(
        1,
        Math.round((Date.parse(row.proposed_end) - Date.parse(row.proposed_start)) / 60_000)
      ),
      outcome_status: row.outcome_status,
      my_outcome: mine,
      can_report: !mine && ended && !cancelled,
      cancelled_at: row.cancelled_at,
      rescheduled_at: row.rescheduled_at,
      can_reschedule: !cancelled && !ended,
      can_cancel: !cancelled && !ended,
      meeting_path: cancelled || ended ? null : `/meet/${row.request_id}`,
      reminder_sent_at: reminders.get(`${row.id}|${Date.parse(row.proposed_start)}`) ?? null,
    };
  });
}

function readCursor(value: string) {
  const [start, id, extra] = value.split("|");
  // Preserve PostgreSQL timestamp precision for sessions starting in the same millisecond.
  if (
    extra !== undefined ||
    !UUID.test(id ?? "") ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(start) ||
    !Number.isFinite(Date.parse(start))
  ) {
    return null;
  }
  return { start, id };
}

export async function listStudySessions(db: SupabaseClient, request: Request) {
  try {
    const userId = await currentUser(db);
    if (!userId) return reject("SIGN_IN_REQUIRED");

    const params = new URL(request.url).searchParams;
    const limit = Number(params.get("limit") ?? "30");
    const status = params.get("outcome_status");
    const cursorValue = params.get("cursor");
    const cursor = cursorValue === null ? null : readCursor(cursorValue);
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50 ||
      (status !== null && !Object.hasOwn(outcomeLabels, status)) ||
      (cursorValue !== null && !cursor)
    ) {
      return reply({ error: "Invalid session list filters.", code: "INVALID_FILTER" }, 422);
    }

    let query = db
      .from("study_sessions")
      .select(selection)
      .or(`requester_id.eq.${userId},receiver_id.eq.${userId}`)
      .order("proposed_start", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit + 1);

    if (status !== null) query = query.eq("outcome_status", status);
    if (cursor) {
      query = query.or(
        `proposed_start.lt.${cursor.start},and(proposed_start.eq.${cursor.start},id.lt.${cursor.id})`
      );
    }

    const { data, error } = await query;
    if (error) return storageError();
    const rows = (data as SessionRow[]).slice(0, limit);
    const last = rows.at(-1);
    const page: SessionPage = {
      sessions: await publicSessions(db, rows, userId),
      next_cursor: data.length > limit && last ? `${last.proposed_start}|${last.id}` : null,
    };
    return reply(page);
  } catch {
    return storageError();
  }
}

export async function getStudySession(db: SupabaseClient, id: string) {
  try {
    const userId = await currentUser(db);
    if (!userId) return reject("SIGN_IN_REQUIRED");
    if (!UUID.test(id)) return reject("SESSION_NOT_FOUND");

    const { data, error } = await db
      .from("study_sessions")
      .select(selection)
      .eq("id", id)
      .or(`requester_id.eq.${userId},receiver_id.eq.${userId}`)
      .maybeSingle();
    if (error) return storageError();
    if (!data) return reject("SESSION_NOT_FOUND");

    const [session] = await publicSessions(db, [data as SessionRow], userId);
    return reply({ session });
  } catch {
    return storageError();
  }
}

/**
 * US-29 AC 3 — move a session. Either participant may, the other is notified
 * of the new details, and the reminder for the new start time follows from the
 * dispatcher (the old one stays in the log, so the move cannot double-remind).
 */
export async function rescheduleStudySession(
  db: SupabaseClient,
  id: string,
  request: Request,
  now = new Date()
) {
  try {
    if (!(await currentUser(db))) return reject("SIGN_IN_REQUIRED");
    if (!UUID.test(id)) return reject("SESSION_NOT_FOUND");

    const body = await request.json().catch(() => null);
    const rawStart = body?.proposed_start;
    const rawEnd = body?.proposed_end;
    if (typeof rawStart !== "string" || Number.isNaN(Date.parse(rawStart))) {
      return scheduleReject("INVALID_SCHEDULE", "proposed_start");
    }
    if (typeof rawEnd !== "string" || Number.isNaN(Date.parse(rawEnd))) {
      return scheduleReject("INVALID_SCHEDULE", "proposed_end");
    }
    const start = Date.parse(rawStart);
    const end = Date.parse(rawEnd);
    if (end <= start) return scheduleReject("INVALID_SCHEDULE", "proposed_end");
    if (start <= now.getTime()) return scheduleReject("SCHEDULE_IN_PAST", "proposed_start");

    const { data, error } = await db.rpc("reschedule_study_session", {
      p_session_id: id,
      p_start: new Date(start).toISOString(),
      p_end: new Date(end).toISOString(),
    });
    if (error) return scheduleError(error);
    return reply({
      ...(data as Record<string, unknown>),
      message: "Session moved. Your study partner has been notified.",
    });
  } catch {
    return storageError();
  }
}

/**
 * US-29 AC 3 — cancel a session: the other participant is told, and no
 * outdated reminder can go out, because the dispatcher skips cancelled rows.
 */
export async function cancelStudySession(db: SupabaseClient, id: string) {
  try {
    if (!(await currentUser(db))) return reject("SIGN_IN_REQUIRED");
    if (!UUID.test(id)) return reject("SESSION_NOT_FOUND");

    const { data, error } = await db.rpc("cancel_study_session", { p_session_id: id });
    if (error) return scheduleError(error);
    return reply({
      ...(data as Record<string, unknown>),
      message: "Session cancelled. Its reminders will not be sent.",
    });
  } catch {
    return storageError();
  }
}

export async function submitSessionOutcome(db: SupabaseClient, id: string, request: Request) {
  try {
    if (!(await currentUser(db))) return reject("SIGN_IN_REQUIRED");
    if (!UUID.test(id)) return reject("SESSION_NOT_FOUND");

    const body = await request.json().catch(() => null);
    if (typeof body?.happened !== "boolean") return reject("INVALID_OUTCOME");

    const { data, error } = await db.rpc("record_session_outcome", {
      p_session_id: id,
      p_happened: body.happened,
    });
    if (error) {
      if (Object.hasOwn(outcomeErrors, error.message)) {
        return reject(error.message as keyof typeof outcomeErrors);
      }
      return storageError();
    }
    return reply(data, 201);
  } catch {
    return storageError();
  }
}
