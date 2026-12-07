/**
 * US-29 Session reminders — HTTP handlers
 *
 *   SR1 (AC 4): reminder preferences default to on an hour ahead, are validated
 *        on write, merge onto what the student already has, and need sign-in.
 *   SR2 (AC 3): a partner session can be moved or cancelled by a participant;
 *        the schedule is validated before the database sees it and every error
 *        the RPC raises maps to a specific status.
 *   SR3 (AC 1, 2, 3): group study sessions are members-only, split into upcoming
 *        and past with the details a reminder needs, and scheduling, moving and
 *        cancelling all go through the notifying RPCs.
 *   SR4 (AC 1): the dispatcher route refuses to run unless it can prove it is
 *        the scheduler, and never reaches for the service-role client otherwise.
 *   SR5 (AC 2, 3): the session list carries the reminder state, the meeting link
 *        and the cancelled flag the UI needs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  getNotificationPreferences,
  updateNotificationPreferences,
} from "../lib/reminders/preferences";
import { dispatchSessionReminders } from "../lib/reminders/dispatch";
import {
  cancelGroupMeeting,
  listGroupMeetings,
  scheduleGroupMeeting,
  updateGroupMeeting,
} from "../lib/groups/meetings";
import {
  cancelStudySession,
  listStudySessions,
  rescheduleStudySession,
} from "../lib/sessions/http";
import { DEFAULT_PREFERENCES, LEAD_MINUTE_CHOICES } from "../lib/reminders/shared";

const me = "11111111-1111-4111-8111-111111111111";
const mate = "22222222-2222-4222-8222-222222222222";
const groupId = "44444444-4444-4444-8444-444444444444";
const goalId = "55555555-5555-4555-8555-555555555555";
const sessionId = "66666666-6666-4666-8666-666666666666";
const requestId = "77777777-7777-4777-8777-777777777777";
const meetingId = "88888888-8888-4888-8888-888888888888";
const notAUuid = "not-a-uuid";

type Call = { table: string; method: string; body: unknown; url: URL };

function db(lookup: (call: Call) => unknown, { signedIn = true, calls = [] as Call[] } = {}) {
  const client = createClient("https://example.supabase.co", "public-test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const call: Call = {
          url,
          table: url.pathname.split("/").pop() ?? "",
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

const signedOut = () => db(() => null, { signedIn: false });
const body = (method: string, value?: unknown) =>
  new Request("http://localhost/api", {
    method,
    ...(value === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: typeof value === "string" ? value : JSON.stringify(value),
        }),
  });
const patch = (value?: unknown) => body("PATCH", value);
const post = (value?: unknown) => body("POST", value);
const json = (res: Response) => res.json();
const code = async (res: Response) => (await res.json()).code;

/* ────────────────────────── SR1: reminder preferences (AC 4) ───────────── */

const prefsTable = (row: unknown) => (c: Call) => {
  if (c.table !== "notification_preferences") return null;
  // GET is the read-before-merge; POST is the upsert echoing the saved row.
  return c.method === "GET" ? row : { user_id: me, ...(c.body as object) };
};

test("SR1: preferences default to reminders on, an hour ahead, with no row stored", async () => {
  const res = await getNotificationPreferences(db(prefsTable([])));
  assert.equal(res.status, 200);
  assert.deepEqual(await json(res), {
    preferences: DEFAULT_PREFERENCES,
    lead_choices: [...LEAD_MINUTE_CHOICES],
  });
});

test("SR1: a stored row is returned, and an unusable lead time falls back to the default", async () => {
  const saved = await json(
    await getNotificationPreferences(
      db(prefsTable([{ session_reminders: false, reminder_lead_minutes: 15 }]))
    )
  );
  assert.deepEqual(saved.preferences, { session_reminders: false, reminder_lead_minutes: 15 });

  // A value outside the CHECK (an older row, or a hand-edited one).
  const odd = await json(
    await getNotificationPreferences(
      db(prefsTable([{ session_reminders: true, reminder_lead_minutes: 7 }]))
    )
  );
  assert.deepEqual(odd.preferences, DEFAULT_PREFERENCES);
});

test("SR1: preferences need sign-in, for reading and for writing", async () => {
  assert.equal((await getNotificationPreferences(signedOut())).status, 401);
  assert.equal(
    (await updateNotificationPreferences(signedOut(), patch({ session_reminders: false }))).status,
    401
  );
});

test("SR1: a write is validated before anything is stored", async () => {
  const cases: [unknown, string, string | undefined][] = [
    [undefined, "INVALID_JSON", undefined],
    ["[]", "INVALID_JSON", undefined],
    [{}, "INVALID_INPUT", undefined],
    [{ session_reminders: "yes" }, "INVALID_INPUT", "session_reminders"],
    [{ reminder_lead_minutes: 45 }, "INVALID_INPUT", "reminder_lead_minutes"],
    [{ reminder_lead_minutes: "60" }, "INVALID_INPUT", "reminder_lead_minutes"],
  ];
  for (const [payload, expected, expectedField] of cases) {
    const calls: Call[] = [];
    const res = await updateNotificationPreferences(
      db(prefsTable([]), { calls }),
      patch(payload as never)
    );
    assert.equal(res.status, 422, `${JSON.stringify(payload)} should be rejected`);
    const reason = await json(res);
    assert.equal(reason.code, expected);
    if (expectedField) assert.equal(reason.field_errors?.[0]?.field, expectedField);
    // Nothing was written.
    assert.deepEqual(
      calls.filter((c) => c.method === "POST"),
      []
    );
  }
});

test("SR1: a one-field write keeps the other field, implicit defaults included", async () => {
  const calls: Call[] = [];
  const off = await updateNotificationPreferences(
    db(prefsTable([{ session_reminders: true, reminder_lead_minutes: 15 }]), { calls }),
    patch({ session_reminders: false })
  );
  assert.equal(off.status, 200);
  const upsert = calls.find((c) => c.method === "POST");
  assert.deepEqual(upsert?.body, {
    user_id: me,
    session_reminders: false,
    reminder_lead_minutes: 15, // untouched
  });
  assert.deepEqual((await json(off)).preferences.session_reminders, false);

  // With no row yet, the default rides along so the stored row is complete.
  const lead: Call[] = [];
  await updateNotificationPreferences(
    db(prefsTable([]), { calls: lead }),
    patch({ reminder_lead_minutes: 1440 })
  );
  assert.deepEqual(lead.find((c) => c.method === "POST")?.body, {
    user_id: me,
    session_reminders: true,
    reminder_lead_minutes: 1440,
  });
});

test("SR1: every offered lead time is accepted (AC 4 — reminders resume on re-enable)", async () => {
  for (const minutes of LEAD_MINUTE_CHOICES) {
    const res = await updateNotificationPreferences(
      db(prefsTable([{ session_reminders: false, reminder_lead_minutes: 60 }])),
      patch({ session_reminders: true, reminder_lead_minutes: minutes })
    );
    assert.equal(res.status, 200);
    assert.deepEqual((await json(res)).preferences, {
      user_id: me,
      session_reminders: true,
      reminder_lead_minutes: minutes,
    });
  }
});

/* ───────────────── SR2: moving and cancelling a partner session (AC 3) ──── */

const now = new Date("2026-12-10T12:00:00Z");
const later = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();

test("SR2: moving or cancelling a session needs sign-in and a real session id", async () => {
  assert.equal(
    await code(
      await rescheduleStudySession(
        signedOut(),
        sessionId,
        patch({ proposed_start: later(2), proposed_end: later(3) }),
        now
      )
    ),
    "SIGN_IN_REQUIRED"
  );
  assert.equal(await code(await cancelStudySession(signedOut(), sessionId)), "SIGN_IN_REQUIRED");
  assert.equal(
    await code(
      await rescheduleStudySession(
        db(() => null),
        notAUuid,
        patch({}),
        now
      )
    ),
    "SESSION_NOT_FOUND"
  );
  assert.equal(
    await code(
      await cancelStudySession(
        db(() => null),
        notAUuid
      )
    ),
    "SESSION_NOT_FOUND"
  );
});

test("SR2: the new schedule is validated before the database sees it", async () => {
  const cases: [unknown, string, string][] = [
    [{}, "INVALID_SCHEDULE", "proposed_start"],
    [{ proposed_start: "whenever", proposed_end: later(3) }, "INVALID_SCHEDULE", "proposed_start"],
    [{ proposed_start: later(2) }, "INVALID_SCHEDULE", "proposed_end"],
    [{ proposed_start: later(3), proposed_end: later(3) }, "INVALID_SCHEDULE", "proposed_end"],
    [{ proposed_start: later(4), proposed_end: later(3) }, "INVALID_SCHEDULE", "proposed_end"],
    [{ proposed_start: later(-1), proposed_end: later(1) }, "SCHEDULE_IN_PAST", "proposed_start"],
  ];
  for (const [payload, expected, expectedField] of cases) {
    const calls: Call[] = [];
    const res = await rescheduleStudySession(
      db(() => null, { calls }),
      sessionId,
      patch(payload as never),
      now
    );
    assert.equal(res.status, 422, `${JSON.stringify(payload)} should be rejected`);
    const reason = await json(res);
    assert.equal(reason.code, expected);
    assert.equal(reason.field_errors?.[0]?.field, expectedField);
    assert.deepEqual(calls, []); // no RPC at all
  }
});

test("SR2: a valid move calls reschedule_study_session, which notifies the partner", async () => {
  const calls: Call[] = [];
  const res = await rescheduleStudySession(
    db((c) => (c.table === "reschedule_study_session" ? { moved: true } : null), { calls }),
    sessionId,
    patch({ proposed_start: later(26), proposed_end: later(27.5) }),
    now
  );
  assert.equal(res.status, 200);
  assert.deepEqual(calls[0]?.body, {
    p_session_id: sessionId,
    p_start: "2026-12-11T14:00:00.000Z",
    p_end: "2026-12-11T15:30:00.000Z",
  });
  assert.match((await json(res)).message, /notified/i);
});

test("SR2: cancelling calls cancel_study_session and says reminders are off", async () => {
  const calls: Call[] = [];
  const res = await cancelStudySession(
    db((c) => (c.table === "cancel_study_session" ? { cancelled: true } : null), { calls }),
    sessionId
  );
  assert.equal(res.status, 200);
  assert.equal(calls[0]?.table, "cancel_study_session");
  assert.deepEqual(calls[0]?.body, { p_session_id: sessionId });
  assert.match((await json(res)).message, /reminders will not be sent/i);
});

test("SR2: each error the schedule RPCs raise maps to its own status", async () => {
  const cases: [string, number, string][] = [
    ["SESSION_NOT_FOUND", 404, "SESSION_NOT_FOUND"],
    ["SESSION_CANCELLED", 409, "SESSION_CANCELLED"],
    ["SESSION_ENDED", 409, "SESSION_ENDED"],
    ["SIGN_IN_REQUIRED", 401, "SIGN_IN_REQUIRED"],
    ["SCHEDULE_IN_PAST", 422, "SCHEDULE_IN_PAST"],
  ];
  for (const [message, status, expected] of cases) {
    const res = await cancelStudySession(
      db((c) => (c.table === "cancel_study_session" ? raised(message) : null)),
      sessionId
    );
    assert.equal(res.status, status, message);
    assert.equal(await code(res), expected);
  }
  // Anything else is a storage failure, not a user error.
  const unknown = await cancelStudySession(
    db((c) => (c.table === "cancel_study_session" ? raised("boom", 500) : null)),
    sessionId
  );
  assert.equal(unknown.status, 503);
});

/* ─────────────────── SR3: scheduled group study sessions (AC 1-3) ───────── */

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
const groupRow = (owner: string) => [
  {
    id: groupId,
    matching_goal_id: goalId,
    created_by: owner,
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

const meeting = (
  id: string,
  start: string,
  end: string,
  { by = me, topic = null as string | null, cancelled = null as string | null } = {}
) => ({
  id,
  group_id: groupId,
  topic,
  scheduled_start: start,
  scheduled_end: end,
  cancelled_at: cancelled,
  created_by: by,
});

/** A member of a group owned by `owner`, with `extra` answering first. */
const inGroup = (
  extra: (c: Call) => unknown = () => undefined,
  {
    owner = me,
    members = roster,
    calls,
  }: { owner?: string; members?: typeof roster; calls?: Call[] } = {}
) =>
  db(
    (c) => {
      const mocked = extra(c);
      if (mocked !== undefined) return mocked;
      if (c.table === "study_groups") return groupRow(owner);
      if (c.table === "study_group_members") return members;
      if (c.table === "matching_goals") return names;
      return [];
    },
    calls ? { calls } : {}
  );

const outsiderRoster = [roster[1]];

test("SR3: group study sessions are members-only", async () => {
  // Signed out.
  for (const res of await Promise.all([
    listGroupMeetings(signedOut(), groupId, now),
    scheduleGroupMeeting(signedOut(), groupId, post({}), now),
    updateGroupMeeting(signedOut(), groupId, meetingId, patch({}), now),
    cancelGroupMeeting(signedOut(), groupId, meetingId),
  ])) {
    assert.equal(res.status, 401);
  }

  // On no roster of this group → 403, the same answer however RLS behaved.
  const left = inGroup(() => undefined, { members: outsiderRoster });
  assert.equal(await code(await listGroupMeetings(left, groupId, now)), "NOT_GROUP_MEMBER");
  assert.equal(
    await code(
      await cancelGroupMeeting(
        inGroup(() => undefined, { members: outsiderRoster }),
        groupId,
        meetingId
      )
    ),
    "NOT_GROUP_MEMBER"
  );

  // Unknown group, and unknown meeting.
  assert.equal(
    await code(
      await listGroupMeetings(
        db(() => []),
        groupId,
        now
      )
    ),
    "GROUP_NOT_FOUND"
  );
  assert.equal(
    await code(
      await listGroupMeetings(
        db(() => []),
        notAUuid,
        now
      )
    ),
    "GROUP_NOT_FOUND"
  );
  assert.equal(
    await code(await cancelGroupMeeting(inGroup(), groupId, notAUuid)),
    "MEETING_NOT_FOUND"
  );
});

test("SR3: the list splits upcoming from history and carries what a reminder shows (AC 2)", async () => {
  const rows = [
    meeting(meetingId, "2026-12-11T18:00:00Z", "2026-12-11T19:30:00Z", {
      topic: "Midterm review",
    }),
    meeting(
      "99999999-9999-4999-8999-999999999999",
      "2026-12-12T15:00:00Z",
      "2026-12-12T16:00:00Z",
      {
        by: mate,
      }
    ),
    meeting("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "2026-12-01T15:00:00Z", "2026-12-01T16:00:00Z"),
    meeting(
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      "2026-12-20T15:00:00Z",
      "2026-12-20T16:00:00Z",
      {
        cancelled: "2026-12-09T09:00:00Z",
      }
    ),
  ];
  const res = await listGroupMeetings(
    inGroup((c) => (c.table === "study_group_meetings" ? rows : undefined), { owner: mate }),
    groupId,
    now
  );
  assert.equal(res.status, 200);
  const page = await json(res);

  // Soonest first; cancelled and finished sessions are history.
  assert.deepEqual(
    page.upcoming.map((m: { id: string }) => m.id),
    [rows[0].id, rows[1].id]
  );
  assert.deepEqual(
    page.past.map((m: { id: string }) => m.id).sort(),
    [rows[2].id, rows[3].id].sort()
  );

  // AC 2 — date, start time, duration, group details and a way in.
  assert.deepEqual(page.upcoming[0], {
    id: rows[0].id,
    group_id: groupId,
    topic: "Midterm review",
    scheduled_start: "2026-12-11T18:00:00Z",
    scheduled_end: "2026-12-11T19:30:00Z",
    duration_minutes: 90,
    created_by: me,
    host_name: "Me Myself",
    cancelled_at: null,
    is_past: false,
    can_manage: true, // the student who scheduled it
    meeting_path: `/groups/${groupId}/meet`,
  });
  // Someone else's session, and this viewer does not own the group.
  assert.equal(page.upcoming[1].can_manage, false);
  assert.equal(page.upcoming[1].host_name, "Group Mate");
});

test("SR3: the group's owner can manage any of its sessions (AC 3)", async () => {
  const res = await listGroupMeetings(
    inGroup(
      (c) =>
        c.table === "study_group_meetings"
          ? [meeting(meetingId, "2026-12-11T18:00:00Z", "2026-12-11T19:00:00Z", { by: mate })]
          : undefined,
      { owner: me }
    ),
    groupId,
    now
  );
  assert.equal((await json(res)).upcoming[0].can_manage, true);
});

test("SR3: a new group session is validated before the RPC runs", async () => {
  const cases: [unknown, string][] = [
    [undefined, "INVALID_JSON"],
    ["[]", "INVALID_JSON"],
    [{}, "INVALID_INPUT"],
    [{ scheduled_start: "2026-12-11T18:00:00Z" }, "INVALID_INPUT"],
    [{ scheduled_start: later(2), scheduled_end: later(1) }, "INVALID_INPUT"],
    [{ scheduled_start: later(-2), scheduled_end: later(1) }, "INVALID_INPUT"],
    // 10 minutes is too short, 9 hours too long.
    [{ scheduled_start: later(2), scheduled_end: later(2 + 10 / 60) }, "INVALID_INPUT"],
    [{ scheduled_start: later(2), scheduled_end: later(11) }, "INVALID_INPUT"],
    [{ scheduled_start: later(2), scheduled_end: later(3), topic: 7 }, "INVALID_INPUT"],
    [
      { scheduled_start: later(2), scheduled_end: later(3), topic: "x".repeat(121) },
      "INVALID_INPUT",
    ],
  ];
  for (const [payload, expected] of cases) {
    const calls: Call[] = [];
    const res = await scheduleGroupMeeting(
      inGroup(() => undefined, { calls }),
      groupId,
      post(payload as never),
      now
    );
    assert.equal(res.status, 422, `${JSON.stringify(payload)} should be rejected`);
    assert.equal(await code(res), expected);
    assert.deepEqual(
      calls.filter((c) => c.table === "schedule_group_meeting"),
      []
    );
  }
});

test("SR3: scheduling goes through schedule_group_meeting, so the group is told (AC 1)", async () => {
  const calls: Call[] = [];
  const res = await scheduleGroupMeeting(
    inGroup((c) => (c.table === "schedule_group_meeting" ? meetingId : undefined), { calls }),
    groupId,
    post({ scheduled_start: later(26), scheduled_end: later(27.5), topic: "  Midterm review  " }),
    now
  );
  assert.equal(res.status, 201);
  const rpc = calls.find((c) => c.table === "schedule_group_meeting");
  assert.deepEqual(rpc?.body, {
    target_group_id: groupId,
    p_start: "2026-12-11T14:00:00.000Z",
    p_end: "2026-12-11T15:30:00.000Z",
    p_topic: "Midterm review", // trimmed
  });
  const saved = await json(res);
  assert.equal(saved.meeting.id, meetingId);
  assert.equal(saved.meeting.duration_minutes, 90);
  assert.equal(saved.meeting.can_manage, true);
  assert.match(saved.message, /reminded/i);
});

test("SR3: moving and cancelling a group session go through their RPCs (AC 3)", async () => {
  const moved: Call[] = [];
  const move = await updateGroupMeeting(
    inGroup((c) => (c.table === "reschedule_group_meeting" ? null : undefined), { calls: moved }),
    groupId,
    meetingId,
    patch({ scheduled_start: later(26), scheduled_end: later(27) }),
    now
  );
  assert.equal(move.status, 200);
  assert.deepEqual(moved.find((c) => c.table === "reschedule_group_meeting")?.body, {
    target_meeting_id: meetingId,
    p_start: "2026-12-11T14:00:00.000Z",
    p_end: "2026-12-11T15:00:00.000Z",
  });
  assert.match((await json(move)).message, /notified/i);

  const dropped: Call[] = [];
  const cancel = await cancelGroupMeeting(
    inGroup((c) => (c.table === "cancel_group_meeting" ? null : undefined), { calls: dropped }),
    groupId,
    meetingId
  );
  assert.equal(cancel.status, 200);
  assert.deepEqual(dropped.find((c) => c.table === "cancel_group_meeting")?.body, {
    target_meeting_id: meetingId,
  });
  assert.match((await json(cancel)).message, /reminders will not be sent/i);
});

test("SR3: each error the group-meeting RPCs raise maps to its own status", async () => {
  const cases: [string, number, string][] = [
    ["MEETING_NOT_FOUND", 404, "MEETING_NOT_FOUND"],
    ["NOT_GROUP_MEMBER", 403, "NOT_GROUP_MEMBER"],
    ["NOT_MEETING_HOST", 403, "NOT_MEETING_HOST"],
    ["MEETING_CANCELLED", 409, "MEETING_CANCELLED"],
    ["MEETING_ENDED", 409, "MEETING_ENDED"],
  ];
  for (const [message, status, expected] of cases) {
    const res = await cancelGroupMeeting(
      inGroup((c) => (c.table === "cancel_group_meeting" ? raised(message) : undefined)),
      groupId,
      meetingId
    );
    assert.equal(res.status, status, message);
    assert.equal(await code(res), expected);
  }
});

/* ───────────────────── SR4: the dispatcher's own front door (AC 1) ──────── */

const authorized = (secret: string) =>
  new Request("http://localhost/api/v1/cron/session-reminders", {
    headers: { authorization: `Bearer ${secret}` },
  });

test("SR4: with no CRON_SECRET the route refuses to dispatch at all", async () => {
  const saved = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  try {
    let built = false;
    const res = await dispatchSessionReminders(authorized("anything"), {
      client: () => {
        built = true;
        return db(() => null);
      },
    });
    assert.equal(res.status, 503);
    assert.equal(await code(res), "CRON_NOT_CONFIGURED");
    assert.equal(built, false);
  } finally {
    if (saved !== undefined) process.env.CRON_SECRET = saved;
  }
});

test("SR4: only the scheduler's bearer token dispatches; nothing else touches the database", async () => {
  const requests = [
    new Request("http://localhost/cron"), // no header at all
    new Request("http://localhost/cron", { headers: { authorization: "Bearer wrong" } }),
    new Request("http://localhost/cron", { headers: { authorization: "Basic s3cret" } }),
    new Request("http://localhost/cron", { headers: { authorization: "s3cret" } }),
    new Request("http://localhost/cron", { headers: { authorization: "Bearer s3cret extra" } }),
  ];
  for (const request of requests) {
    let built = false;
    const res = await dispatchSessionReminders(request, {
      secret: "s3cret",
      client: () => {
        built = true;
        return db(() => null);
      },
    });
    assert.equal(res.status, 401, request.headers.get("authorization") ?? "(no header)");
    assert.equal(await code(res), "UNAUTHORIZED");
    assert.equal(built, false);
  }
});

test("SR4: an authorized run calls dispatch_session_reminders and reports its counts", async () => {
  const calls: Call[] = [];
  const res = await dispatchSessionReminders(authorized("s3cret"), {
    secret: "s3cret",
    client: () =>
      db(
        (c) =>
          c.table === "dispatch_session_reminders"
            ? { reminders: "3", partner: "1", group: "2", now: "2026-12-10T12:00:00+00:00" }
            : null,
        { calls }
      ),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await json(res), {
    reminders: 3,
    partner: 1,
    group: 2,
    now: "2026-12-10T12:00:00+00:00",
  });
  assert.equal(calls[0]?.table, "dispatch_session_reminders");
  assert.equal(calls[0]?.method, "POST");
});

test("SR4: a failing dispatch is reported, not swallowed", async () => {
  const res = await dispatchSessionReminders(authorized("s3cret"), {
    secret: "s3cret",
    client: () =>
      db((c) =>
        c.table === "dispatch_session_reminders" ? raised("permission denied", 403) : null
      ),
  });
  assert.equal(res.status, 503);
  assert.equal(await code(res), "DISPATCH_FAILED");
});

/* ───────────── SR5: what the sessions list tells the student (AC 2, 3) ──── */

const sessionRow = (
  id: string,
  start: string,
  end: string,
  { cancelled = null as string | null, rescheduled = null as string | null } = {}
) => ({
  id,
  request_id: requestId,
  requester_id: me,
  receiver_id: mate,
  session_topic: "Greedy algorithms",
  proposed_start: start,
  proposed_end: end,
  outcome_status: "pending",
  cancelled_at: cancelled,
  rescheduled_at: rescheduled,
  session_outcomes: [],
});

test("SR5: the list carries the reminder, the meeting link and the cancelled flag", async () => {
  const soon = new Date(Date.now() + 36 * 3_600_000);
  const soonEnd = new Date(soon.getTime() + 45 * 60_000);
  const over = new Date(Date.now() - 48 * 3_600_000);
  const overEnd = new Date(over.getTime() + 60 * 60_000);
  const killed = new Date(Date.now() + 72 * 3_600_000);

  const res = await listStudySessions(
    db((c) => {
      if (c.table === "study_sessions")
        return [
          sessionRow(sessionId, soon.toISOString(), soonEnd.toISOString(), {
            rescheduled: "2026-12-09T08:00:00Z",
          }),
          sessionRow(
            "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            over.toISOString(),
            overEnd.toISOString()
          ),
          sessionRow(
            "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            killed.toISOString(),
            killed.toISOString(),
            {
              cancelled: "2026-12-09T09:00:00Z",
            }
          ),
        ];
      if (c.table === "profiles") return [{ user_id: mate, full_name: "Group Mate" }];
      if (c.table === "session_reminders")
        return [
          {
            session_id: sessionId,
            starts_at: soon.toISOString(),
            sent_at: "2026-12-09T23:00:00Z",
          },
        ];
      return [];
    }),
    new Request("http://localhost/api/v1/me/sessions")
  );
  assert.equal(res.status, 200);
  const [upcoming, ended, cancelled] = (await json(res)).sessions;

  // AC 2 — duration and the way into the meeting; AC 1 — the reminder's state.
  assert.equal(upcoming.duration_minutes, 45);
  assert.equal(upcoming.partner_name, "Group Mate");
  assert.equal(upcoming.meeting_path, `/meet/${requestId}`);
  assert.equal(upcoming.reminder_sent_at, "2026-12-09T23:00:00Z");
  assert.equal(upcoming.rescheduled_at, "2026-12-09T08:00:00Z");
  assert.equal(upcoming.can_reschedule, true);
  assert.equal(upcoming.can_cancel, true);
  assert.equal(upcoming.can_report, false);

  // A finished session can be reported on, but not moved.
  assert.equal(ended.can_report, true);
  assert.equal(ended.can_reschedule, false);
  assert.equal(ended.meeting_path, null);
  assert.equal(ended.reminder_sent_at, null);

  // AC 3 — a cancelled session is inert: no meeting, no outcome, no reminder.
  assert.equal(cancelled.cancelled_at, "2026-12-09T09:00:00Z");
  assert.equal(cancelled.can_report, false);
  assert.equal(cancelled.can_reschedule, false);
  assert.equal(cancelled.can_cancel, false);
  assert.equal(cancelled.meeting_path, null);
});

test("SR5: the reminder log is matched to the session's current start time", async () => {
  const soon = new Date(Date.now() + 36 * 3_600_000);
  const client: SupabaseClient = db((c) => {
    if (c.table === "study_sessions")
      return [
        sessionRow(
          sessionId,
          soon.toISOString(),
          new Date(soon.getTime() + 3_600_000).toISOString()
        ),
      ];
    if (c.table === "profiles") return [];
    if (c.table === "session_reminders")
      // The reminder that was sent for the session's *old* start time.
      return [
        {
          session_id: sessionId,
          starts_at: new Date(soon.getTime() - 7_200_000).toISOString(),
          sent_at: "2026-12-09T23:00:00Z",
        },
      ];
    return [];
  });
  const page = await json(await listStudySessions(client, new Request("http://localhost/api")));
  // A moved session shows as "not reminded yet", because it will be reminded again.
  assert.equal(page.sessions[0].reminder_sent_at, null);
});
