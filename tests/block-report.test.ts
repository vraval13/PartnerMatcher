/**
 * US-30 — Block and report a user: HTTP handlers.
 *
 *   BR1: block / unblock / list require sign-in and valid input.
 *   BR2: duplicate blocks and reports are acknowledged, not repeated.
 *   BR3: reports need a known reason; details are never echoed back.
 *   BR4: administrator routes answer 404 to regular students.
 *   BR5: blocked students are refused requests, messages and calls, and
 *        disappear from search results.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import {
  blockUser,
  listBlockedUsers,
  listReports,
  resolveReport,
  submitReport,
  unblockUser,
} from "../lib/safety/http";
import { sendMessage, getThread } from "../lib/chat/http";
import { createCallToken } from "../lib/chat/call";
import { findMatches } from "../lib/matching/http";

const me = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const connId = "44444444-4444-4444-8444-444444444444";

type Call = { name: string; url: URL; method: string; body: unknown };
type Answer = { status: number; error: object };

const fail = (code: string, message: string, status = 400): Answer => ({
  status,
  error: { code, message },
});

function db(lookup: (call: Call) => unknown, { signedIn = true, calls = [] as Call[] } = {}) {
  const client = createClient("https://example.supabase.co", "public-test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const call: Call = {
          name: url.pathname.split("/").pop()!,
          url,
          method: init?.method ?? "GET",
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        };
        calls.push(call);
        const value = lookup(call) ?? null;
        const answer = value as Answer | null;
        const failed = !!answer && typeof answer === "object" && "error" in answer;
        return new Response(JSON.stringify(failed ? answer!.error : value), {
          status: failed ? answer!.status : 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  });
  Object.defineProperty(client, "auth", {
    value: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({
        data: { user: signedIn ? { id: me, email: "me@example.edu" } : null },
        error: signedIn ? null : new Error("No session"),
      }),
    },
  });
  return client;
}

const post = (value: unknown) =>
  new Request("http://localhost/api", { method: "POST", body: JSON.stringify(value) });

test("BR1: every student route needs sign-in", async () => {
  const anonymous = db(() => assert.fail("must not query"), { signedIn: false });
  for (const response of [
    await listBlockedUsers(anonymous),
    await blockUser(anonymous, post({ user_id: other })),
    await unblockUser(anonymous, other),
    await submitReport(anonymous, post({ user_id: other, reason: "spam" })),
  ]) {
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  }
});

test("BR1: blocking validates the target and calls block_user", async () => {
  const calls: Call[] = [];
  const client = db(() => ({ blocked: true, already_blocked: false }), { calls });
  assert.equal((await blockUser(client, post({ user_id: "nope" }))).status, 422);
  assert.equal((await blockUser(client, post({ user_id: me }))).status, 422);
  assert.equal(calls.length, 0);

  const response = await blockUser(client, post({ user_id: other }));
  assert.equal(response.status, 201);
  assert.equal(calls[0].name, "block_user");
  assert.deepEqual(calls[0].body, { p_user_id: other });
});

test("BR1: unblocking deletes only the caller's row; 404 when not blocked", async () => {
  const calls: Call[] = [];
  const response = await unblockUser(
    db(() => [{ blocked_id: other }], { calls }),
    other
  );
  assert.equal(response.status, 200);
  assert.equal(calls[0].method, "DELETE");
  assert.equal(calls[0].url.searchParams.get("blocker_id"), `eq.${me}`);
  assert.equal(calls[0].url.searchParams.get("blocked_id"), `eq.${other}`);
  assert.equal(
    (
      await unblockUser(
        db(() => []),
        other
      )
    ).status,
    404
  );
});

test("BR1: the blocked list adds profile fields readable by the signed-in student", async () => {
  const calls: Call[] = [];
  const row = { user_id: other, display_name: "Sam", blocked_at: "2026-12-07T10:00:00Z" };
  const profile = { full_name: "Sam Lee", university: "NYU", major: "Computer Science" };
  const response = await listBlockedUsers(
    db(
      ({ name }) =>
        name === "list_blocked_users"
          ? [row]
          : [{ ...profile, user_id: other, email: "private@example.edu" }],
      { calls }
    )
  );
  assert.equal(calls[1].name, "profiles");
  assert.equal(calls[1].url.searchParams.get("user_id"), `in.(${other})`);
  assert.deepEqual((await response.json()).blocked, [{ ...row, profile }]);
});

test("BR1: the blocked list still works when the profile is unavailable", async () => {
  const row = { user_id: other, display_name: "Sam", blocked_at: "2026-12-07T10:00:00Z" };
  for (const unavailable of [[], fail("42501", "permission denied", 403)]) {
    const response = await listBlockedUsers(
      db(({ name }) => (name === "list_blocked_users" ? [row] : unavailable))
    );
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).blocked, [row]);
  }
});

test("BR2: a repeated block or report is acknowledged without a new record", async () => {
  const blocked = await blockUser(
    db(() => ({ already_blocked: true })),
    post({ user_id: other })
  );
  assert.equal(blocked.status, 200);

  const reported = await submitReport(
    db(() => ({ report_id: "r1", duplicate: true })),
    post({ user_id: other, reason: "spam" }),
    () => true
  );
  assert.equal(reported.status, 200);
  const body = await reported.json();
  assert.equal(body.duplicate, true);
  assert.match(body.message, /already have an open report/);
});

test("BR3: reports require a known reason and a bounded description", async () => {
  const client = db(() => assert.fail("must not query"));
  const cases = [
    { user_id: other },
    { user_id: other, reason: "because" },
    { user_id: other, reason: "spam", description: 5 },
    { user_id: other, reason: "spam", description: "x".repeat(1001) },
    { user_id: me, reason: "spam" },
  ];
  for (const value of cases)
    assert.equal((await submitReport(client, post(value), () => true)).status, 422);
  const limited = await submitReport(client, post({ user_id: other, reason: "spam" }), () => false);
  assert.equal(limited.status, 429);
});

test("BR3: a recorded report returns a confirmation and no report details", async () => {
  const calls: Call[] = [];
  const response = await submitReport(
    db(() => ({ report_id: "r1", duplicate: false }), { calls }),
    post({ user_id: other, reason: "harassment", description: "  rude messages  " }),
    () => true
  );
  assert.equal(response.status, 201);
  assert.deepEqual(calls[0].body, {
    p_user_id: other,
    p_reason: "harassment",
    p_description: "rude messages",
  });
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ["duplicate", "message", "recorded"]);
});

test("BR4: regular students get 404 from administrator routes", async () => {
  const client = db(() => fail("42501", "NOT_ADMIN", 403));
  const listed = await listReports(client, new URL("http://localhost/api"));
  assert.equal(listed.status, 404);
  const resolved = await resolveReport(client, connId, post({ status: "reviewed" }));
  assert.equal(resolved.status, 404);
});

test("BR4: database errors are not exposed", async () => {
  const response = await listReports(
    db(() => fail("XX000", "relation secret_table exploded", 500)),
    new URL("http://localhost/api")
  );
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /secret_table/);
});

const connection = [
  { id: connId, requester_id: me, receiver_id: other, status: "accepted", session_topic: null },
];

test("BR5: a message refused by RLS is reported as unavailable", async () => {
  const response = await sendMessage(
    db((c) =>
      c.name === "connections"
        ? connection
        : fail("42501", "new row violates row-level security policy", 403)
    ),
    connId,
    post({ body: "hello" }),
    () => true
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "INTERACTION_UNAVAILABLE");
});

test("BR5: a blocked conversation cannot message or start a call", async () => {
  const client = db((c) =>
    c.name === "connections" ? connection : c.name === "connection_is_open" ? false : []
  );
  const thread = await getThread(client, connId, new URL("http://localhost/api"));
  assert.equal((await thread.json()).connection.can_message, false);

  const call = await createCallToken(client, connId, post({}), {
    config: { url: "wss://x", apiKey: "k", apiSecret: "s".repeat(32) },
    allow: () => true,
  });
  assert.equal(call.status, 403);
});

test("BR5: blocked students are left out of search results", async () => {
  const goalId = "55555555-5555-4555-8555-555555555555";
  const stored = {
    id: goalId,
    user_id: me,
    information_version: 1,
    mode: "course",
    display_name: "Me",
    institution: "NYU",
    course_code: "CS-1",
    topic: "React",
    timezone: "UTC",
    category: null,
    subject_or_skill: null,
    proficiency_level: null,
    assignment_id: null,
    due_date: null,
    location_preference: "online",
    location: "",
    archived_at: null,
    is_listed: true,
    matching_availability: [
      { weekday: 3, start_time: "10:00:00", end_time: "11:00:00", timezone: "UTC" },
    ],
  };
  const search = (blocked: object[]) =>
    db((c) => {
      if (c.name === "user_blocks") return blocked;
      if (c.name === "matching_goals")
        return c.url.searchParams.has("id")
          ? stored
          : [{ ...stored, id: connId, user_id: other, display_name: "Blocked" }];
      return [];
    });
  const run = async (blocked: object[]) => {
    const response = await findMatches(
      search(blocked),
      post({ goal_id: goalId }),
      new Date("2026-11-02T00:00:00Z")
    );
    assert.equal(response.status, 200);
    return (await response.json()).matches as unknown[];
  };
  assert.equal((await run([])).length, 1);
  assert.deepEqual(await run([{ blocked_id: other }]), []);
});
