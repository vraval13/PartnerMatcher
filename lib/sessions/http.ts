import type { SupabaseClient } from "@supabase/supabase-js";
import {
  outcomeLabels,
  type SessionOutcome,
  type OutcomeStatus,
  type StudySession,
  type SessionPage,
} from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const selection =
  "id,request_id,requester_id,receiver_id,session_topic,proposed_start,proposed_end,outcome_status,session_outcomes(id,happened,submitted_at)";

type SessionRow = {
  id: string;
  request_id: string;
  requester_id: string;
  receiver_id: string;
  session_topic: string | null;
  proposed_start: string;
  proposed_end: string;
  outcome_status: OutcomeStatus;
  session_outcomes: SessionOutcome[];
};

const outcomeErrors = {
  SIGN_IN_REQUIRED: [401, "Sign in to report a session outcome."],
  INVALID_OUTCOME: [422, "Choose whether the session took place."],
  SESSION_NOT_FOUND: [404, "Study session not found."],
  SESSION_NOT_ENDED: [409, "You can report the outcome after the session ends."],
  OUTCOME_ALREADY_RECORDED: [409, "You already reported this session."],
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

  const now = Date.now();
  return rows.map((row): StudySession => {
    const mine = row.session_outcomes[0] ?? null;
    return {
      id: row.id,
      connection_id: row.request_id,
      topic: row.session_topic,
      partner_name: names.get(partnerId(row, userId)) ?? null,
      proposed_start: row.proposed_start,
      proposed_end: row.proposed_end,
      outcome_status: row.outcome_status,
      my_outcome: mine,
      can_report: !mine && Date.parse(row.proposed_end) <= now,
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
