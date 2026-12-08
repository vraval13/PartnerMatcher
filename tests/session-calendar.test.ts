/**
 * US-31 — Add a session to my calendar.
 *
 *   CAL1 (AC 1/AC 2): a confirmed session produces a valid .ics download with
 *        the session title, date, start/end, partner name and meeting link.
 *   CAL2 (AC 4): the UID in the .ics is deterministic (`<id>@partnermatcher`),
 *        so importing the file a second time replaces rather than duplicates
 *        the existing calendar event.
 *   CAL3 (AC 3/cancelled): a cancelled session returns STATUS:CANCELLED in the
 *        .ics so calendar apps display the event as cancelled.
 *   CAL4 (AC 3/rescheduled): a rescheduled session carries the new times and a
 *        note in the description; the UID is unchanged.
 *   CAL5: sign-in is required; a missing or invalid session ID is 404.
 *   CAL6: the ics builder folds long lines per RFC 5545 §3.1.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getSessionCalendar } from "../lib/calendar/http";
import { buildIcs, icsDate } from "../lib/calendar/ics";

// ── stub IDs ─────────────────────────────────────────────────────────────────

const me = "11111111-1111-4111-8111-111111111111";
const partner = "22222222-2222-4222-8222-222222222222";
const sessionId = "66666666-6666-4666-8666-666666666666";
const requestId = "77777777-7777-4777-8777-777777777777";
const notAUuid = "not-a-uuid";

const future = new Date(Date.now() + 3_600_000).toISOString();
const futureEnd = new Date(Date.now() + 7_200_000).toISOString();

// ── test stub helpers ────────────────────────────────────────────────────────

type Call = { table: string; method: string; url: URL };

function db(lookup: (call: Call) => unknown, { signedIn = true } = {}): SupabaseClient {
  const client = createClient("https://example.supabase.co", "public-test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const table = url.pathname.split("/").pop() ?? "";
        const call: Call = { table, method: init?.method ?? "GET", url };
        const data = lookup(call);
        // Allow handlers to return a raw Response (e.g. simulated DB error)
        if (data instanceof Response) return data;
        const empty = Array.isArray(data) ? data.length === 0 : data == null;
        return new Response(JSON.stringify(empty ? null : data), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  });
  // Mock auth.getUser the same way other test suites do — bypasses the
  // real Supabase Auth HTTP round-trip which isn't needed in unit tests.
  Object.defineProperty(client, "auth", {
    value: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({
        data: { user: signedIn ? { id: me, email: "alice@nyu.edu" } : null },
        error: signedIn ? null : new Error("Not authenticated"),
      }),
    },
  });
  return client;
}

function sessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: sessionId,
    request_id: requestId,
    requester_id: me,
    receiver_id: partner,
    session_topic: "Graphs and Trees",
    proposed_start: future,
    proposed_end: futureEnd,
    cancelled_at: null,
    rescheduled_at: null,
    ...overrides,
  };
}

function profileRow(name = "Bob B.") {
  return { full_name: name };
}

// ── CAL1: basic .ics download ────────────────────────────────────────────────

test("CAL1: a confirmed session returns a .ics with correct fields", async () => {
  const client = db((call) => {
    if (call.table === "study_sessions") return [sessionRow()];
    if (call.table === "profiles") return [profileRow()];
    return null;
  });

  const response = await getSessionCalendar(client, sessionId);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type") ?? "", /text\/calendar/);
  assert.match(
    response.headers.get("Content-Disposition") ?? "",
    new RegExp(`session-${sessionId}\\.ics`)
  );

  const body = await response.text();
  assert.match(body, /BEGIN:VCALENDAR/);
  assert.match(body, /BEGIN:VEVENT/);
  assert.match(body, /END:VEVENT/);
  assert.match(body, /END:VCALENDAR/);
  assert.match(body, /SUMMARY:Graphs and Trees with Bob B\./);
  assert.match(body, /DESCRIPTION:/);
  assert.match(body, /Bob B\./); // partner name in description
  assert.match(body, /DTSTART:/);
  assert.match(body, /DTEND:/);
  assert.match(body, /LOCATION:.*\/meet\//); // meeting link
  // Must NOT have STATUS:CANCELLED for an active session
  assert.doesNotMatch(body, /STATUS:CANCELLED/);
});

// ── CAL2: stable UID prevents duplicates ────────────────────────────────────

test("CAL2: the UID is deterministic so re-importing cannot duplicate the event", async () => {
  const client = db((call) => {
    if (call.table === "study_sessions") return [sessionRow()];
    if (call.table === "profiles") return [profileRow()];
    return null;
  });

  const r1 = await getSessionCalendar(client, sessionId);
  const r2 = await getSessionCalendar(client, sessionId);
  const b1 = await r1.text();
  const b2 = await r2.text();

  const uid1 = b1.match(/UID:(.+)/)?.[1]?.trim();
  const uid2 = b2.match(/UID:(.+)/)?.[1]?.trim();
  assert.ok(uid1, "UID must be present");
  assert.equal(uid1, uid2, "UID must be identical across downloads");
  assert.equal(uid1, `${sessionId}@partnermatcher`);
});

// ── CAL3: cancelled session gets STATUS:CANCELLED ───────────────────────────

test("CAL3: a cancelled session includes STATUS:CANCELLED in the .ics", async () => {
  const cancelledAt = new Date(Date.now() - 3_600_000).toISOString();
  const client = db((call) => {
    if (call.table === "study_sessions") return [sessionRow({ cancelled_at: cancelledAt })];
    if (call.table === "profiles") return [profileRow()];
    return null;
  });

  const response = await getSessionCalendar(client, sessionId);
  assert.equal(response.status, 200);
  const body = await response.text();
  assert.match(body, /STATUS:CANCELLED/);
  assert.match(body, /cancelled/i); // cancellation note in description
  // UID must still be stable (same as a non-cancelled import)
  assert.match(body, new RegExp(`UID:${sessionId}@partnermatcher`));
});

// ── CAL4: rescheduled session carries updated times ─────────────────────────

test("CAL4: a rescheduled session's .ics carries the new times and a reschedule note", async () => {
  const newStart = new Date(Date.now() + 10_800_000).toISOString();
  const newEnd = new Date(Date.now() + 14_400_000).toISOString();
  const rescheduledAt = new Date().toISOString();
  const client = db((call) => {
    if (call.table === "study_sessions")
      return [
        sessionRow({
          proposed_start: newStart,
          proposed_end: newEnd,
          rescheduled_at: rescheduledAt,
        }),
      ];
    if (call.table === "profiles") return [profileRow()];
    return null;
  });

  const response = await getSessionCalendar(client, sessionId);
  assert.equal(response.status, 200);
  const body = await response.text();
  // Times must reflect the new schedule
  assert.match(body, new RegExp(`DTSTART:${icsDate(newStart)}`));
  assert.match(body, new RegExp(`DTEND:${icsDate(newEnd)}`));
  // Description must mention rescheduling
  assert.match(body, /rescheduled/i);
  assert.doesNotMatch(body, /STATUS:CANCELLED/);
});

// ── CAL5: auth and not-found guards ─────────────────────────────────────────

test("CAL5: unauthenticated requests return 401", async () => {
  const client = db(() => null, { signedIn: false });
  const response = await getSessionCalendar(client, sessionId);
  assert.equal(response.status, 401);
  const body = await response.json();
  assert.equal(body.code, "SIGN_IN_REQUIRED");
});

test("CAL5: an invalid UUID returns 404", async () => {
  const client = db(() => null);
  const response = await getSessionCalendar(client, notAUuid);
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.code, "SESSION_NOT_FOUND");
});

test("CAL5: a session that does not belong to the user is 404", async () => {
  const client = db((call) => {
    // The RLS filter means no row is returned for a session you don't own.
    if (call.table === "study_sessions") return [];
    return null;
  });
  const response = await getSessionCalendar(client, sessionId);
  assert.equal(response.status, 404);
  const body = await response.json();
  assert.equal(body.code, "SESSION_NOT_FOUND");
});

// ── CAL6: .ics builder unit tests ────────────────────────────────────────────

test("CAL6: buildIcs produces valid RFC 5545 structure", () => {
  const content = buildIcs({
    sessionId,
    title: "Algorithms with Alice",
    description: "Review BFS and DFS\nBring notes.",
    startAt: future,
    endAt: futureEnd,
  });

  // CRLF line endings
  assert.ok(content.includes("\r\n"), "must use CRLF line endings");
  // Required properties
  assert.match(content, /BEGIN:VCALENDAR/);
  assert.match(content, /VERSION:2\.0/);
  assert.match(content, /BEGIN:VEVENT/);
  assert.match(content, /UID:/);
  assert.match(content, /DTSTART:/);
  assert.match(content, /DTEND:/);
  assert.match(content, /END:VEVENT/);
  assert.match(content, /END:VCALENDAR/);
  // Newlines in description must be escaped as \n (RFC 5545)
  assert.match(content, /Review BFS and DFS\\nBring notes\./);
});

test("CAL6: buildIcs folds lines longer than 75 characters", () => {
  const longTitle = "A".repeat(80);
  const content = buildIcs({
    sessionId,
    title: longTitle,
    description: "short",
    startAt: future,
    endAt: futureEnd,
  });
  // Every CRLF-delimited segment (before the folding continuation space) must
  // be ≤ 75 characters.
  const lines = content.split("\r\n");
  for (const line of lines) {
    assert.ok(line.length <= 75, `Line exceeds 75 chars (${line.length}): ${line.slice(0, 40)}…`);
  }
});

test("CAL6: icsDate formats a UTC timestamp correctly", () => {
  const result = icsDate("2026-12-07T14:30:00.000Z");
  assert.equal(result, "20261207T143000Z");
});

test("CAL6: STATUS:CANCELLED is omitted for active events", () => {
  const content = buildIcs({
    sessionId,
    title: "Active session",
    description: "desc",
    startAt: future,
    endAt: futureEnd,
    cancelled: false,
  });
  assert.doesNotMatch(content, /STATUS:CANCELLED/);
});

test("CAL6: STATUS:CANCELLED is present when cancelled flag is set", () => {
  const content = buildIcs({
    sessionId,
    title: "Cancelled session",
    description: "desc",
    startAt: future,
    endAt: futureEnd,
    cancelled: true,
  });
  assert.match(content, /STATUS:CANCELLED/);
});
