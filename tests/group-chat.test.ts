/**
 * US-28 Group chat & group video — HTTP handlers
 *
 *   GC1 (AC 1): every group endpoint needs sign-in, a real group, and a current
 *        membership row; non-members get 403 NOT_GROUP_MEMBER and unknown
 *        groups get 404 GROUP_NOT_FOUND (so non-members cannot probe).
 *   GC2 (AC 2): the thread pages ascending with has_more, carries the roster and
 *        read markers; sending validates the body, posts as the caller only,
 *        and is rate limited.
 *   GC3 (AC 3): a group call token is signed only for members, grants exactly
 *        the group's one room, needs LiveKit configured, and can announce
 *        itself in the chat.
 *   GC4 (AC 4): leaving and removal map the database's membership errors, and
 *        once the membership row is gone every endpoint refuses the student.
 *   GC5: my-group-chats lists labels, last message and unread totals.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { TokenVerifier } from "livekit-server-sdk";
import {
  getGroupMembers,
  getGroupThread,
  leaveGroup,
  listGroupChats,
  loadGroupAccess,
  markGroupRead,
  removeGroupMember,
  sendGroupMessage,
} from "../lib/groups/http";
import { createGroupCallToken } from "../lib/groups/call";
import { groupGoalLabel, groupRoomName, type GroupMessage } from "../lib/groups/shared";

const me = "11111111-1111-4111-8111-111111111111";
const mate = "22222222-2222-4222-8222-222222222222";
const outsider = "33333333-3333-4333-8333-333333333333";
const groupId = "44444444-4444-4444-8444-444444444444";
const goalId = "55555555-5555-4555-8555-555555555555";

type Call = { url: URL; method: string; body: unknown };

function db(lookup: (call: Call) => unknown, { signedIn = true, calls = [] as Call[] } = {}) {
  const client = createClient("https://example.supabase.co", "public-test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const call: Call = {
          url: new URL(String(input)),
          method: init?.method ?? "GET",
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        };
        calls.push(call);
        const value = lookup(call);
        // A handler under test can be fed a PostgREST failure directly.
        if (value instanceof Response) return value;
        return new Response(JSON.stringify(value ?? null), {
          status: 200,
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

/** What PostgREST returns when a `raise exception` reaches the client. */
const raised = (message: string, status = 400) =>
  new Response(JSON.stringify({ message, code: "P0001", details: null, hint: null }), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const table = (c: Call) => c.url.pathname.split("/").pop();
const goalRow = {
  category: null,
  mode: "topic",
  institution: "NYU",
  course_code: "CS-GY 6063",
  topic: "Graphs",
  assignment_id: null,
  exam_date: null,
  subject_or_skill: null,
};
const group = [
  {
    id: groupId,
    matching_goal_id: goalId,
    created_by: me,
    capacity: 5,
    participant_count: 2,
    matching_goals: goalRow,
  },
];
const roster = [
  { user_id: me, joined_at: "2026-12-01T10:00:00Z" },
  { user_id: mate, joined_at: "2026-12-01T11:00:00Z" },
];
const names = [
  { user_id: me, display_name: "Me Myself" },
  { user_id: mate, display_name: "Group Mate" },
];
const msg = (n: number, sender: string | null = mate, kind: GroupMessage["kind"] = "text") => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  group_id: groupId,
  sender_id: sender,
  kind,
  body: `message ${n}`,
  created_at: new Date(Date.UTC(2026, 11, 2, 12, n)).toISOString(),
});

/** A member's view: the group, its roster and the member names. */
const member = (extra: (c: Call) => unknown = () => undefined, calls?: Call[]) =>
  db(
    (c) => {
      const mocked = extra(c);
      if (mocked !== undefined) return mocked;
      if (table(c) === "study_groups") return group;
      if (table(c) === "study_group_members") return roster;
      if (table(c) === "matching_goals") return names;
      return [];
    },
    calls ? { calls } : {}
  );

/** The same group after this student left or was removed: no row for them. */
const exMember = (extra: (c: Call) => unknown = () => undefined) =>
  member((c) => {
    const mocked = extra(c);
    if (mocked !== undefined) return mocked;
    if (table(c) === "study_group_members")
      return [{ user_id: mate, joined_at: roster[1].joined_at }];
    return undefined;
  });

const signedOut = () => db(() => null, { signedIn: false });
const post = (value?: unknown) =>
  new Request("http://localhost/api", {
    method: "POST",
    ...(value === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: typeof value === "string" ? value : JSON.stringify(value),
        }),
  });
const url = (query = "") => new URL(`http://localhost/x${query}`);
const code = async (res: Response) => (await res.json()).code;

// ── GC1: the single authorization gate ───────────────────────────────────────

test("GC1: loadGroupAccess resolves members, ownership and names; strangers are denied", async () => {
  const access = await loadGroupAccess(member(), groupId, me);
  assert.notEqual(access, "denied");
  assert.notEqual(access, "missing");
  if (typeof access === "string") return;
  assert.equal(access.is_owner, true);
  assert.deepEqual(access.members, [
    {
      user_id: me,
      display_name: "Me Myself",
      joined_at: "2026-12-01T10:00:00Z",
      is_owner: true,
      is_me: true,
    },
    {
      user_id: mate,
      display_name: "Group Mate",
      joined_at: "2026-12-01T11:00:00Z",
      is_owner: false,
      is_me: false,
    },
  ]);

  // Not on the roster → denied, whatever RLS returned.
  assert.equal(await loadGroupAccess(member(), groupId, outsider), "denied");
  // Group gone (or hidden) → missing.
  assert.equal(
    await loadGroupAccess(
      db((c) => (table(c) === "study_groups" ? [] : [])),
      groupId,
      me
    ),
    "missing"
  );
});

test("GC1: every group endpoint requires sign-in", async () => {
  const codes = await Promise.all([
    listGroupChats(signedOut()),
    getGroupThread(signedOut(), groupId, url()),
    sendGroupMessage(signedOut(), groupId, post({ body: "hi" })),
    markGroupRead(signedOut(), groupId),
    getGroupMembers(signedOut(), groupId),
    leaveGroup(signedOut(), groupId),
    removeGroupMember(signedOut(), groupId, post({ user_id: mate })),
    createGroupCallToken(signedOut(), groupId, post()),
  ]);
  for (const res of codes) assert.equal(res.status, 401);
  assert.equal(codes[0].headers.get("Cache-Control"), "private, no-store");
});

test("GC1: unknown groups and malformed ids are 404 GROUP_NOT_FOUND for everyone", async () => {
  const gone = db((c) => (table(c) === "study_groups" ? [] : []));
  for (const res of [
    await getGroupThread(gone, groupId, url()),
    await getGroupThread(member(), "not-a-uuid", url()),
    await sendGroupMessage(gone, groupId, post({ body: "hi" }), () => true),
    await markGroupRead(gone, groupId),
    await getGroupMembers(gone, groupId),
    await createGroupCallToken(gone, groupId, post(), { config, allow: () => true }),
  ]) {
    assert.equal(res.status, 404);
    assert.equal(await code(res), "GROUP_NOT_FOUND");
  }
});

test("GC1/GC4: a student who left or was removed is refused everywhere (403)", async () => {
  const ex = exMember;
  for (const res of [
    await getGroupThread(ex(), groupId, url()),
    await sendGroupMessage(ex(), groupId, post({ body: "still here?" }), () => true),
    await markGroupRead(ex(), groupId),
    await getGroupMembers(ex(), groupId),
    await createGroupCallToken(ex(), groupId, post(), { config, allow: () => true }),
  ]) {
    assert.equal(res.status, 403);
    assert.equal(await code(res), "NOT_GROUP_MEMBER");
  }
});

// ── GC2: reading and sending ─────────────────────────────────────────────────

test("GC2: the thread ascends, reports has_more, and carries roster and markers", async () => {
  const calls: Call[] = [];
  const newestFirst = [msg(3), msg(2, me), msg(1, mate, "system")];
  const client = member((c) => {
    if (table(c) === "group_messages") return newestFirst;
    if (table(c) === "group_reads")
      return [
        { user_id: me, last_read_at: "2026-12-02T12:05:00Z" },
        { user_id: mate, last_read_at: "2026-12-02T12:02:30Z" },
      ];
    return undefined;
  }, calls);

  const res = await getGroupThread(client, groupId, url("?limit=2&before=2026-12-02T13:00:00Z"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.has_more, true);
  assert.deepEqual(
    data.messages.map((m: GroupMessage) => m.body),
    ["message 2", "message 3"]
  );
  assert.equal(data.group.goal_label, "NYU · CS-GY 6063 · Graphs");
  assert.equal(data.group.can_message, true);
  assert.equal(data.group.is_owner, true);
  assert.equal(data.members.length, 2);
  assert.equal(data.reads.length, 2);
  assert.equal(data.me, me);

  const query = calls.find((c) => table(c) === "group_messages")!.url.searchParams;
  assert.equal(query.get("limit"), "3");
  assert.equal(query.get("group_id"), `eq.${groupId}`);
  assert.equal(query.get("created_at"), "lt.2026-12-02T13:00:00.000Z");
});

test("GC2: an invalid `before` cursor is a 422", async () => {
  const res = await getGroupThread(member(), groupId, url("?before=tomorrow"));
  assert.equal(res.status, 422);
});

test("GC2: sending validates the body and the rate limit", async () => {
  const allow = () => true;
  assert.equal((await sendGroupMessage(member(), groupId, post("{nope"), allow)).status, 422);
  const empty = await sendGroupMessage(member(), groupId, post({ body: " \n\n " }), allow);
  assert.equal(empty.status, 422);
  assert.equal(await code(empty), "EMPTY_MESSAGE");
  const long = await sendGroupMessage(member(), groupId, post({ body: "x".repeat(2001) }), allow);
  assert.equal(long.status, 422);
  assert.equal(await code(long), "MESSAGE_TOO_LONG");
  const limited = await sendGroupMessage(member(), groupId, post({ body: "hi" }), () => false);
  assert.equal(limited.status, 429);
  assert.equal(await code(limited), "RATE_LIMITED");
});

test("GC2: a valid message is normalized and inserted as the caller", async () => {
  const calls: Call[] = [];
  const client = member((c) => {
    if (table(c) === "group_messages" && c.method === "POST")
      return { ...msg(9, me), body: (c.body as { body: string }).body };
    return undefined;
  }, calls);
  const res = await sendGroupMessage(
    client,
    groupId,
    post({ body: "  let's\r\n\n\n\nstart  " }),
    () => true
  );
  assert.equal(res.status, 201);
  assert.equal((await res.json()).message.body, "let's\n\nstart");
  assert.deepEqual(calls.find((c) => c.method === "POST")!.body, {
    group_id: groupId,
    sender_id: me,
    kind: "text",
    body: "let's\n\nstart",
  });
});

test("GC2: marking read upserts only the caller's own marker", async () => {
  const calls: Call[] = [];
  const res = await markGroupRead(
    member(() => undefined, calls),
    groupId,
    new Date("2026-12-02T15:00:00Z")
  );
  assert.equal(res.status, 200);
  const upsert = calls.find((c) => c.method === "POST")!;
  assert.equal(table(upsert), "group_reads");
  assert.equal(upsert.url.searchParams.get("on_conflict"), "group_id,user_id");
  assert.deepEqual(upsert.body, {
    group_id: groupId,
    user_id: me,
    last_read_at: "2026-12-02T15:00:00.000Z",
  });
});

test("GC2: the roster endpoint returns the group and its members", async () => {
  const res = await getGroupMembers(member(), groupId);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.group.participant_count, 2);
  assert.deepEqual(
    data.members.map((m: { display_name: string }) => m.display_name),
    ["Me Myself", "Group Mate"]
  );
});

// ── GC3: group video ─────────────────────────────────────────────────────────

const config = { url: "wss://test.livekit.cloud", apiKey: "APItest", apiSecret: "s".repeat(40) };

test("GC3: a group token joins exactly the group's room, as the caller", async () => {
  const calls: Call[] = [];
  const client = member(() => undefined, calls);
  const res = await createGroupCallToken(client, groupId, post({ announce: true }), {
    config,
    allow: () => true,
    now: new Date("2026-12-02T12:00:00Z"),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.url, config.url);
  assert.equal(data.room, groupRoomName(groupId));
  assert.equal(data.room, `pm-group-${groupId}`);
  assert.equal(data.name, "Me Myself");
  assert.equal(data.expires_at, "2026-12-02T14:00:00.000Z");

  const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(data.token);
  assert.equal(claims.sub, me);
  assert.equal(claims.name, "Me Myself");
  assert.equal(claims.video?.room, `pm-group-${groupId}`);
  assert.equal(claims.video?.roomJoin, true);
  assert.equal(claims.video?.canPublish, true);
  assert.equal(claims.video?.roomCreate, false);
  assert.equal(claims.video?.roomAdmin, false);
  assert.equal(claims.video?.roomList, false);

  // announce leaves a Join card in the group chat.
  assert.deepEqual(calls.find((c) => c.method === "POST" && table(c) === "group_messages")!.body, {
    group_id: groupId,
    sender_id: me,
    kind: "call",
    body: "Me Myself started a group video meeting.",
  });
});

test("GC3: joining without announce posts nothing, and LiveKit must be configured", async () => {
  const calls: Call[] = [];
  const res = await createGroupCallToken(
    member(() => undefined, calls),
    groupId,
    post(),
    {
      config,
      allow: () => true,
    }
  );
  assert.equal(res.status, 200);
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);

  const off = await createGroupCallToken(member(), groupId, post(), {
    config: null,
    allow: () => true,
  });
  assert.equal(off.status, 503);
  assert.equal(await code(off), "CALL_UNAVAILABLE");

  const limited = await createGroupCallToken(member(), groupId, post(), {
    config,
    allow: () => false,
  });
  assert.equal(limited.status, 429);
  assert.equal(await code(limited), "RATE_LIMITED");

  const bad = await createGroupCallToken(member(), groupId, post("{nope"), {
    config,
    allow: () => true,
  });
  assert.equal(bad.status, 422);
});

// ── GC4: leaving and removal ─────────────────────────────────────────────────

test("GC4: leaving calls the database function and reports the closed access", async () => {
  const calls: Call[] = [];
  const res = await leaveGroup(
    member(() => undefined, calls),
    groupId
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.left, true);
  assert.equal(data.group_id, groupId);
  const rpc = calls.find((c) => table(c) === "leave_study_group")!;
  assert.equal(rpc.method, "POST");
  assert.deepEqual(rpc.body, { target_group_id: groupId });
  assert.equal((await leaveGroup(member(), "not-a-uuid")).status, 404);
});

test("GC4: removal is owner-only, never yourself, and members only", async () => {
  const calls: Call[] = [];
  const ok = await removeGroupMember(
    member(() => undefined, calls),
    groupId,
    post({ user_id: mate })
  );
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).removed_user_id, mate);
  const rpc = calls.find((c) => table(c) === "remove_study_group_member")!;
  assert.deepEqual(rpc.body, { target_group_id: groupId, target_user_id: mate });

  // Validation of the target.
  for (const payload of [{}, { user_id: "nobody" }, { user_id: 7 }]) {
    const res = await removeGroupMember(member(), groupId, post(payload));
    assert.equal(res.status, 422);
    assert.equal(await code(res), "INVALID_INPUT");
  }
  assert.equal((await removeGroupMember(member(), groupId, post("{nope"))).status, 422);

  // Every error the database function raises maps to its own reply.
  const cases: [string, number, string][] = [
    ["NOT_GROUP_OWNER", 403, "NOT_GROUP_OWNER"],
    ["REMOVE_SELF_NOT_ALLOWED", 422, "REMOVE_SELF_NOT_ALLOWED"],
    ["NOT_GROUP_MEMBER", 404, "NOT_GROUP_MEMBER"],
    ["GROUP_NOT_FOUND", 404, "GROUP_NOT_FOUND"],
  ];
  for (const [raise, status, expected] of cases) {
    const failing = member((c) =>
      table(c) === "remove_study_group_member" ? raised(raise) : undefined
    );
    const res = await removeGroupMember(failing, groupId, post({ user_id: mate }));
    assert.equal(res.status, status, raise);
    assert.equal(await code(res), expected, raise);
  }

  const leftTwice = member((c) =>
    table(c) === "leave_study_group" ? raised("NOT_GROUP_MEMBER") : undefined
  );
  const res = await leaveGroup(leftTwice, groupId);
  assert.equal(res.status, 404);
  assert.equal(await code(res), "NOT_GROUP_MEMBER");
});

// ── GC5: my group chats ──────────────────────────────────────────────────────

test("GC5: my group chats carry labels, last message, sender names and unread totals", async () => {
  const res = await listGroupChats(
    db((c) => {
      if (table(c) === "list_study_group_chats")
        return [
          {
            group_id: groupId,
            matching_goal_id: goalId,
            created_by: me,
            capacity: 5,
            participant_count: 3,
            joined_at: "2026-12-01T10:00:00Z",
            last_body: "See you at 5.",
            last_kind: "text",
            last_sender_id: mate,
            last_at: "2026-12-02T10:00:00Z",
            unread_count: "4",
          },
          {
            group_id: outsider,
            matching_goal_id: goalId,
            created_by: mate,
            capacity: 3,
            participant_count: 2,
            joined_at: "2026-11-30T10:00:00Z",
            last_body: null,
            last_kind: null,
            last_sender_id: null,
            last_at: null,
            unread_count: 0,
          },
        ];
      // Two different reads of matching_goals: goals by id, names by user_id.
      if (table(c) === "matching_goals")
        return c.url.searchParams.has("id") ? [{ id: goalId, ...goalRow }] : names;
      return [];
    })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.unread_total, 4);
  assert.equal(data.me, me);
  assert.equal(data.groups[0].goal_label, "NYU · CS-GY 6063 · Graphs");
  assert.equal(data.groups[0].unread_count, 4);
  assert.equal(data.groups[0].last_sender_name, "Group Mate");
  assert.deepEqual(data.groups[0].last_message, {
    body: "See you at 5.",
    kind: "text",
    sender_id: mate,
    created_at: "2026-12-02T10:00:00Z",
  });
  assert.equal(data.groups[1].last_message, null);
  assert.equal(data.groups[1].last_sender_name, null);
});

test("GC5: goal labels cover exams, skills, assignments and missing goals", () => {
  assert.equal(groupGoalLabel(null), "Study group");
  assert.equal(
    groupGoalLabel({
      category: "exam_prep",
      subject_or_skill: "Linear Algebra",
      exam_date: "2026-12-18",
    }),
    "Exam prep · Linear Algebra · 2026-12-18"
  );
  assert.equal(
    groupGoalLabel({ category: "skill_practice", subject_or_skill: "Rust" }),
    "Skill practice · Rust"
  );
  assert.equal(
    groupGoalLabel([
      { mode: "assignment", institution: "NYU", course_code: "CS-GY 6063", assignment_id: "HW4" },
    ]),
    "NYU · CS-GY 6063 · Assignment HW4"
  );
  assert.equal(groupGoalLabel({ mode: "topic" }), "Course study");
});
