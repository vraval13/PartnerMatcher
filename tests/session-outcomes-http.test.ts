import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { getStudySession, listStudySessions, submitSessionOutcome } from "../lib/sessions/http";

const actor = "11111111-1111-4111-8111-111111111111";
const partner = "22222222-2222-4222-8222-222222222222";
const session = "33333333-3333-4333-8333-333333333333";
const connection = "44444444-4444-4444-8444-444444444444";
const started = "2026-01-01T12:00:00.123456+00:00";
const ended = "2026-01-01T13:00:00+00:00";
const url = "http://localhost/api/v1/me/sessions";

function db(handleFetch: typeof fetch, signedIn = true) {
  const client = createClient("https://example.supabase.co", "public-test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: handleFetch },
  });
  Object.defineProperty(client, "auth", {
    value: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({ data: { user: signedIn ? { id: actor } : null }, error: null }),
    },
  });
  return client;
}

function request(body: unknown) {
  return new Request(url, { method: "POST", body: JSON.stringify(body) });
}

test("US-18 API: listing uses caller scope and stable pagination, and exposes only the caller's report", async () => {
  const client = db(async (input) => {
    const query = new URL(String(input));
    if (query.pathname.endsWith("/profiles")) {
      return Response.json([{ user_id: partner, full_name: "Maya" }]);
    }
    // US-29: the caller's own reminder log for the listed sessions.
    if (query.pathname.endsWith("/session_reminders")) {
      assert.equal(query.searchParams.get("session_kind"), "eq.partner");
      return Response.json([
        { session_id: session, starts_at: started, sent_at: "2026-01-01T11:00:00+00:00" },
      ]);
    }
    assert.equal(query.searchParams.get("limit"), "2");
    assert.deepEqual(query.searchParams.getAll("or"), [
      `(requester_id.eq.${actor},receiver_id.eq.${actor})`,
      `(proposed_start.lt.${started},and(proposed_start.eq.${started},id.lt.${session}))`,
    ]);
    const row = {
      id: session,
      request_id: connection,
      requester_id: actor,
      receiver_id: partner,
      session_topic: "Spanish practice",
      proposed_start: started,
      proposed_end: ended,
      outcome_status: "awaiting_other",
      cancelled_at: null,
      rescheduled_at: null,
      session_outcomes: [{ id: "my-outcome", happened: false, submitted_at: ended }],
    };
    return Response.json([row, { ...row, id: "previous-session" }]);
  });

  const params = new URLSearchParams({ limit: "1", cursor: `${started}|${session}` });
  const response = await listStudySessions(client, new Request(`${url}?${params}`));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), {
    sessions: [
      {
        id: session,
        request_id: connection,
        topic: "Spanish practice",
        partner_name: "Maya",
        proposed_start: started,
        proposed_end: ended,
        duration_minutes: 60,
        outcome_status: "awaiting_other",
        my_outcome: { id: "my-outcome", happened: false, submitted_at: ended },
        can_report: false,
        // US-29: a session that has ended is inert, and its reminder was sent.
        cancelled_at: null,
        rescheduled_at: null,
        can_reschedule: false,
        can_cancel: false,
        meeting_path: null,
        reminder_sent_at: "2026-01-01T11:00:00+00:00",
      },
    ],
    next_cursor: `${started}|${session}`,
  });

  const missing = await getStudySession(
    db(async () => Response.json([])),
    session
  );
  assert.equal(missing.status, 404);
});

test("US-18 API: validates JSON and translates one-report and time errors without sending raw database errors", async () => {
  const shouldNotQuery = db(async () => assert.fail("Invalid input must not reach the database"));
  assert.equal(
    (await submitSessionOutcome(shouldNotQuery, session, request({ happened: "yes" }))).status,
    422
  );
  const anonymous = db(async () => assert.fail("Anonymous users must not access sessions"), false);
  assert.equal((await listStudySessions(anonymous, new Request(url))).status, 401);

  for (const [rpcError, expected] of [
    ["SESSION_NOT_ENDED", 409],
    ["OUTCOME_ALREADY_RECORDED", 409],
    ["SESSION_NOT_FOUND", 404],
    ["internal details", 503],
  ] as const) {
    const client = db(async (input, init) => {
      assert.ok(new URL(String(input)).pathname.endsWith("/rpc/record_session_outcome"));
      assert.deepEqual(JSON.parse(String(init?.body)), {
        p_session_id: session,
        p_happened: false,
      });
      return Response.json({ message: rpcError }, { status: 400 });
    });

    const response = await submitSessionOutcome(
      client,
      session,
      request({ happened: false, reporter_id: partner })
    );
    assert.equal(response.status, expected);
    const payload = await response.json();
    if (expected === 503) assert.doesNotMatch(payload.error, /internal details/);
    else assert.equal(payload.code, rpcError);
  }
});
