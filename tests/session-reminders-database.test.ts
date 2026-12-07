/**
 * US-29 session reminders — real Postgres (PGlite) with RLS.
 *
 *   RDB1: a reminder goes out once the lead time is reached, to every
 *         participant of the session, and never twice (AC 1).
 *   RDB2: the reminder carries the date, start time, duration, the partner or
 *         group, and a way into the meeting (AC 2).
 *   RDB3: rescheduling notifies the other participant and earns a reminder for
 *         the new time; cancelling suppresses the reminder entirely (AC 3).
 *   RDB4: turning reminders off silences them; turning them back on resumes
 *         them for an upcoming session (AC 4).
 *   RDB5: a group session reminds every current member, and only members
 *         (AC 1 with more than two participants).
 *   RDB6: the dispatcher and the meeting tables are not reachable from a
 *         signed-in session; preferences and the reminder log are own-row only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const eve = "33333333-3333-4333-8333-333333333333";
const goalA = "aaaaaaaa-0000-4000-8000-00000000000a";
const goalB = "aaaaaaaa-0000-4000-8000-00000000000b";
const goalE = "aaaaaaaa-0000-4000-8000-00000000000e";

function migration(suffix: string) {
  const file = readdirSync("supabase/migrations").find((f) => f.endsWith(suffix))!;
  assert.ok(file, suffix);
  return readFileSync(`supabase/migrations/${file}`, "utf8");
}

async function setup() {
  const db = new PGlite();
  // Stand-ins for the parts of the schema US-18/US-19/US-21/US-28 depend on.
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    insert into auth.users values ('${alice}'), ('${bob}'), ('${eve}');

    create function public.set_updated_at() returns trigger language plpgsql as $fn$
    begin new.updated_at := now(); return new; end $fn$;

    create type public.notification_type_enum as enum (
      'connection_request', 'connection_accepted', 'connection_rejected',
      'session_reminder', 'session_cancelled', 'new_match', 'system'
    );
    create table public.notifications(
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade,
      type public.notification_type_enum not null,
      title text not null,
      body text,
      metadata jsonb not null default '{}'::jsonb,
      is_read boolean not null default false,
      created_at timestamptz not null default now()
    );
    alter table public.notifications enable row level security;
    grant select on public.notifications to authenticated;
    create policy notifications_own on public.notifications for select to authenticated
      using (user_id = (select auth.uid()));

    create table public.profiles(
      user_id uuid primary key references auth.users(id) on delete cascade,
      full_name text,
      timezone text not null default 'UTC',
      is_discoverable boolean not null default true,
      matching_paused boolean not null default false
    );
    insert into public.profiles(user_id) select id from auth.users;
    grant select on public.profiles to authenticated;

    create table public.matching_goals(
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade,
      display_name text,
      information_version smallint not null default 1,
      category text,
      subject_or_skill text,
      subject_or_skill_key text,
      exam_date date,
      mode text,
      institution text,
      course_code text,
      assignment_id uuid,
      topic text,
      is_listed boolean not null default true,
      archived_at timestamptz,
      created_at timestamptz not null default now()
    );
    insert into public.matching_goals(id, user_id, display_name, mode, institution, course_code, topic) values
      ('${goalA}', '${alice}', 'Alice A.', 'topic', 'NYU', 'CS-GY 6063', 'Graphs'),
      ('${goalB}', '${bob}', 'Bob B.', 'topic', 'NYU', 'CS-GY 6063', 'Graphs'),
      ('${goalE}', '${eve}', 'Eve E.', 'topic', 'NYU', 'CS-GY 6063', 'Graphs');
    alter table public.matching_goals enable row level security;
    grant select on public.matching_goals to authenticated;
    create policy goals_read_listed on public.matching_goals for select to authenticated
      using (is_listed and archived_at is null);

    create table public.connections(
      id uuid primary key default gen_random_uuid(),
      requester_id uuid not null references auth.users(id),
      receiver_id uuid not null references auth.users(id),
      status text not null,
      session_topic text,
      proposed_start timestamptz,
      proposed_end timestamptz,
      goal_id uuid references public.matching_goals(id) on delete set null,
      candidate_goal_id uuid references public.matching_goals(id) on delete set null
    );
    alter table public.connections enable row level security;
    grant select on public.connections to authenticated;
    create policy connections_read on public.connections for select to authenticated
      using ((select auth.uid()) in (requester_id, receiver_id));
  `);
  await db.exec(migration("_us18_study_sessions_us14_recurring_partners.sql"));
  await db.exec(migration("_us21_group_study_sessions.sql"));
  await db.exec(migration("_us28_group_chat_video.sql"));
  await db.exec(migration("_us29_session_reminders.sql"));
  return db;
}

const as = (db: PGlite, user: string) =>
  db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${user}';`);

/**
 * PGlite's `now()` only has millisecond resolution, so consecutive statements
 * can share one `created_at`. Advancing the clock keeps a chat notice strictly
 * newer than the ones before it instead of leaving the order to a random uuid.
 */
const tick = (db: PGlite) => db.query("select pg_sleep(0.005)");

/** Runs the dispatcher the way the cron route does: as the service role. */
async function dispatch(db: PGlite, now = "now()") {
  await db.exec("reset role");
  const { rows } = await db.query<{ out: Record<string, number> }>(
    `select public.dispatch_session_reminders(${now}) as out`
  );
  const { reminders, partner, group } = rows[0].out;
  return { reminders, partner, group };
}

type Note = { type: string; title: string; body: string; metadata: Record<string, unknown> };

async function inbox(db: PGlite, user: string, kind?: string) {
  await db.exec("reset role");
  const { rows } = await db.query<Note>(
    `select type::text as type, title, body, metadata from public.notifications
      where user_id = $1 and ($2::text is null or metadata->>'event' = $2)
      order by created_at, title`,
    [user, kind ?? null]
  );
  return rows;
}

/** An accepted request whose session starts `minutes` from now. */
async function partnerSession(db: PGlite, minutes: number, topic = "BFS and DFS") {
  await db.exec("reset role");
  const { rows: created } = await db.query<{ id: string }>(
    `insert into public.connections (
       requester_id, receiver_id, status, session_topic, proposed_start, proposed_end,
       goal_id, candidate_goal_id
     ) values ($1, $2, 'accepted', $3,
               now() + make_interval(mins => $4::int),
               now() + make_interval(mins => $4::int) + interval '45 minutes',
               $5, $6)
     returning id`,
    [alice, bob, topic, minutes, goalA, goalB]
  );
  const { rows } = await db.query<{ id: string }>(
    "select id from public.study_sessions where request_id = $1",
    [created[0].id]
  );
  assert.equal(rows.length, 1, "accepting the request creates the session");
  return rows[0].id;
}

async function prefs(db: PGlite, user: string, on: boolean, lead = 60) {
  await as(db, user);
  await db.query(
    `insert into public.notification_preferences (user_id, session_reminders, reminder_lead_minutes)
     values ($1, $2, $3)
     on conflict (user_id) do update
       set session_reminders = excluded.session_reminders,
           reminder_lead_minutes = excluded.reminder_lead_minutes`,
    [user, on, lead]
  );
}

test("US-29 (AC 1/AC 2/AC 4): reminders fire at the lead time, once, with the session's details", async (t) => {
  const db = await setup();
  t.after(() => db.close());

  // ── RDB1: outside the lead window nothing is sent.
  const session = await partnerSession(db, 90);
  assert.deepEqual(await dispatch(db), { reminders: 0, partner: 0, group: 0 });
  assert.deepEqual(await inbox(db, alice), []);

  // ── RDB1 (AC 1): inside it, both participants are reminded — once each.
  let run = await dispatch(db, "now() + interval '31 minutes'");
  assert.equal(run.partner, 2);
  assert.equal(run.group, 0);
  assert.equal((await dispatch(db, "now() + interval '31 minutes'")).reminders, 0, "idempotent");
  assert.equal((await dispatch(db, "now() + interval '58 minutes'")).reminders, 0, "still once");

  // ── RDB2 (AC 2): date, start time, duration, partner, and a way in.
  const [note] = await inbox(db, alice, "session_reminder");
  assert.equal(note.type, "session_reminder");
  assert.equal(note.title, "Study session reminder");
  assert.match(
    note.body,
    /^BFS and DFS with Bob B\. · \w+, \w+ \d+ at \d{1,2}:\d\d [AP]M · 45 min$/
  );
  assert.equal(note.metadata.session_kind, "partner");
  assert.equal(note.metadata.session_id, session);
  assert.equal(note.metadata.duration_minutes, 45);
  assert.equal(note.metadata.lead_minutes, 60);
  assert.equal(note.metadata.partner_id, bob);
  assert.equal(note.metadata.partner_name, "Bob B.");
  assert.equal(note.metadata.details_path, "/sessions");
  const { rows: request } = await db.query<{ request_id: string }>(
    "select request_id from public.study_sessions where id = $1",
    [session]
  );
  assert.equal(note.metadata.meeting_path, `/meet/${request[0].request_id}`);
  // Bob is reminded in his own right, about Alice.
  assert.equal((await inbox(db, bob, "session_reminder"))[0].metadata.partner_name, "Alice A.");

  // ── RDB4 (AC 4): with reminders off, an eligible session is skipped.
  await prefs(db, alice, false);
  await prefs(db, bob, true, 120);
  const quiet = await partnerSession(db, 100, "Dijkstra");
  run = await dispatch(db, "now() + interval '1 minute'");
  assert.equal(run.partner, 1, "only the student who kept reminders on");
  assert.equal((await inbox(db, alice, "session_reminder")).length, 1, "nothing new for alice");
  assert.equal((await inbox(db, bob, "session_reminder")).length, 2);

  // ── RDB4 (AC 4): re-enabling resumes them for that same upcoming session.
  await prefs(db, alice, true, 120);
  assert.equal((await dispatch(db, "now() + interval '2 minutes'")).partner, 1);
  const resumed = await inbox(db, alice, "session_reminder");
  assert.equal(resumed.length, 2);
  const resumedNote = resumed.find((n) => n.metadata.session_id === quiet);
  assert.ok(resumedNote, "the resumed reminder is the one for the still-upcoming session");
  assert.equal(resumedNote.metadata.lead_minutes, 120);

  // ── RDB6: the log is the student's own, and the dispatcher is out of reach.
  await as(db, alice);
  const { rows: mine } = await db.query<{ user_id: string }>(
    "select user_id from public.session_reminders"
  );
  assert.equal(mine.length, 2);
  assert.ok(
    mine.every((r) => r.user_id === alice),
    "a student sees only their own reminder log"
  );
  await assert.rejects(
    db.query("select public.dispatch_session_reminders(now())"),
    /permission denied/,
    "only the service role may send notifications to other students"
  );
  await assert.rejects(
    db.query(
      "insert into public.session_reminders(user_id, session_kind, session_id, starts_at, lead_minutes) values ($1, 'partner', $2, now(), 60)",
      [alice, session]
    ),
    /permission denied/
  );
  await as(db, eve);
  assert.equal((await db.query("select * from public.session_reminders")).rows.length, 0);
  assert.equal((await db.query("select * from public.notification_preferences")).rows.length, 0);
  await assert.rejects(
    db.query(
      "insert into public.notification_preferences(user_id, session_reminders) values ($1, false)",
      [alice]
    ),
    /row-level security/,
    "nobody can mute someone else's reminders"
  );
});

test("US-29 (AC 3): rescheduling re-arms the reminder and cancelling suppresses it", async (t) => {
  const db = await setup();
  t.after(() => db.close());

  // ── RDB3: the reminder for the original time has already gone out.
  const session = await partnerSession(db, 30, "Greedy algorithms");
  assert.equal((await dispatch(db)).partner, 2);

  // ── RDB3: moving it tells the other participant the new details…
  await as(db, alice);
  await db.query("select public.reschedule_study_session($1, $2, $3)", [
    session,
    "2099-06-01T15:00:00Z",
    "2099-06-01T16:30:00Z",
  ]);
  const [moved] = await inbox(db, bob, "session_updated");
  assert.equal(moved.type, "system");
  assert.equal(moved.title, "Study session moved");
  assert.match(moved.body, /^Alice A\. moved “Greedy algorithms” to \w+, Jun 1 at \d/);
  assert.match(moved.body, / · 90 min$/);
  assert.equal(moved.metadata.duration_minutes, 90);
  assert.equal(moved.metadata.actor_id, alice);
  assert.equal((await inbox(db, alice, "session_updated")).length, 0, "not told about own change");

  // …and the new start time earns a fresh reminder, while the old one stands.
  assert.equal((await dispatch(db, "'2099-06-01T14:30:00Z'::timestamptz")).partner, 2);
  await db.exec("reset role");
  assert.equal(
    (
      await db.query<{ n: number }>(
        "select count(*)::int as n from public.session_reminders where user_id = $1",
        [alice]
      )
    ).rows[0].n,
    2,
    "one reminder per start time, old one kept as history"
  );

  // ── RDB3: a cancelled session never reminds anyone again.
  await as(db, bob);
  await db.query("select public.cancel_study_session($1)", [session]);
  const [killed] = await inbox(db, alice, "session_cancelled");
  assert.equal(killed.type, "session_cancelled");
  assert.equal(killed.title, "Study session cancelled");
  assert.match(killed.body, /^Bob B\. cancelled “Greedy algorithms” on \w+, Jun 1 at /);
  assert.equal(killed.metadata.session_id, session);

  await as(db, alice);
  await db
    .query("select public.reschedule_study_session($1, $2, $3)", [
      session,
      "2099-07-01T15:00:00Z",
      "2099-07-01T16:00:00Z",
    ])
    .then(
      () => assert.fail("a cancelled session cannot be moved"),
      (error: Error) => assert.match(error.message, /SESSION_CANCELLED/)
    );
  assert.equal((await dispatch(db, "'2099-07-01T14:30:00Z'::timestamptz")).reminders, 0);
  // US-18's reporter agrees: there is no outcome to record for it.
  await assert.rejects(
    db.query("select public.record_session_outcome($1, true)", [session]),
    /SESSION_CANCELLED/
  );

  // Only participants, only sane windows, only live sessions.
  await as(db, eve);
  await assert.rejects(
    db.query("select public.cancel_study_session($1)", [session]),
    /SESSION_NOT_FOUND/
  );
  const live = await partnerSession(db, 400, "Flow networks");
  await as(db, alice);
  await assert.rejects(
    db.query("select public.reschedule_study_session($1, $2, $3)", [
      live,
      "2099-06-01T16:00:00Z",
      "2099-06-01T15:00:00Z",
    ]),
    /INVALID_SCHEDULE/
  );
  await assert.rejects(
    db.query("select public.reschedule_study_session($1, $2, $3)", [
      live,
      "2000-01-01T15:00:00Z",
      "2000-01-01T16:00:00Z",
    ]),
    /SCHEDULE_IN_PAST/
  );
});

test("US-29 (AC 1/AC 2): a group session reminds every current member", async (t) => {
  const db = await setup();
  t.after(() => db.close());

  await as(db, alice);
  const group = (
    await db.query<{ id: string }>("select public.create_study_group($1) as id", [goalA])
  ).rows[0].id;
  await as(db, bob);
  await db.query("select public.join_study_group($1)", [group]);
  await tick(db);

  // ── RDB6: only members schedule, and only through the RPC.
  await as(db, eve);
  await assert.rejects(
    db.query(
      "select public.schedule_group_meeting($1, now() + interval '2 hours', now() + interval '3 hours')",
      [group]
    ),
    /NOT_GROUP_MEMBER/
  );
  await as(db, alice);
  await assert.rejects(
    db.query(
      `insert into public.study_group_meetings (group_id, scheduled_start, scheduled_end)
       values ($1, now() + interval '2 hours', now() + interval '3 hours')`,
      [group]
    ),
    /permission denied/,
    "a meeting cannot be created without its notices"
  );

  const meeting = (
    await db.query<{ id: string }>(
      `select public.schedule_group_meeting(
         $1, now() + interval '90 minutes', now() + interval '150 minutes', 'Problem set 4'
       ) as id`,
      [group]
    )
  ).rows[0].id;

  // The group chat carries the notice; the other member gets a notification.
  const { rows: notices } = await db.query<{ body: string; kind: string }>(
    "select body, kind from public.group_messages where group_id = $1 order by created_at, id",
    [group]
  );
  assert.equal(notices.at(-1)!.kind, "system");
  assert.match(notices.at(-1)!.body, /^Alice A\. scheduled “Problem set 4” for \w+, /);
  assert.equal((await inbox(db, bob, "group_meeting_scheduled")).length, 1);
  assert.equal((await inbox(db, alice, "group_meeting_scheduled")).length, 0);

  // ── RDB5 (AC 1): every current member is reminded in their own right.
  assert.deepEqual(await dispatch(db), { reminders: 0, partner: 0, group: 0 });
  let run = await dispatch(db, "now() + interval '31 minutes'");
  assert.equal(run.group, 2);
  assert.equal((await dispatch(db, "now() + interval '32 minutes'")).reminders, 0, "idempotent");

  // ── RDB2 (AC 2): the group's own details and a way into the call.
  const [note] = await inbox(db, bob, "session_reminder");
  assert.equal(note.title, "Group study session reminder");
  assert.match(
    note.body,
    /^Problem set 4 · NYU · CS-GY 6063 · Graphs · \w+, \w+ \d+ at \d{1,2}:\d\d [AP]M · 60 min · 2 members$/
  );
  assert.equal(note.metadata.session_kind, "group");
  assert.equal(note.metadata.group_id, group);
  assert.equal(note.metadata.participant_count, 2);
  assert.equal(note.metadata.meeting_path, `/groups/${group}/meet`);
  assert.equal(note.metadata.details_path, `/groups/${group}`);

  // ── RDB5: a student who is not a member is not a participant.
  assert.deepEqual(await inbox(db, eve), []);

  // ── RDB5 (AC 4): a member who leaves stops being reminded.
  await as(db, bob);
  await db.query("select public.leave_study_group($1)", [group]);
  await as(db, alice);
  await db.query("select public.reschedule_group_meeting($1, $2, $3)", [
    meeting,
    "2099-06-01T15:00:00Z",
    "2099-06-01T16:00:00Z",
  ]);
  run = await dispatch(db, "'2099-06-01T14:30:00Z'::timestamptz");
  assert.equal(run.group, 1, "only the remaining member");
  assert.equal((await inbox(db, bob, "session_reminder")).length, 1, "nothing new after leaving");

  // ── RDB3 (AC 3): cancelling a group session stops its reminders.
  await as(db, eve);
  await db.query("select public.join_study_group($1)", [group]);
  await as(db, alice);
  await db.query("select public.cancel_group_meeting($1)", [meeting]);
  assert.equal((await inbox(db, eve, "group_meeting_cancelled")).length, 1);
  assert.equal((await inbox(db, eve, "group_meeting_cancelled"))[0].type, "session_cancelled");
  assert.equal((await dispatch(db, "'2099-06-01T14:45:00Z'::timestamptz")).reminders, 0);
  await assert.rejects(
    db.query("select public.cancel_group_meeting($1)", [meeting]),
    /MEETING_CANCELLED/
  );

  // Only the host or the group's owner may move or cancel a group session.
  const next = (
    await db.query<{ id: string }>(
      `select public.schedule_group_meeting(
         $1, now() + interval '3 hours', now() + interval '4 hours'
       ) as id`,
      [group]
    )
  ).rows[0].id;
  await as(db, eve);
  await assert.rejects(
    db.query("select public.cancel_group_meeting($1)", [next]),
    /NOT_MEETING_HOST/
  );
  const hosted = (
    await db.query<{ id: string }>(
      `select public.schedule_group_meeting(
         $1, now() + interval '5 hours', now() + interval '6 hours'
       ) as id`,
      [group]
    )
  ).rows[0].id;
  await db.query("select public.cancel_group_meeting($1)", [hosted]);
  await as(db, bob);
  await assert.rejects(
    db.query("select public.cancel_group_meeting($1)", [next]),
    /NOT_GROUP_MEMBER/,
    "a student who left the group is no longer part of its sessions"
  );
  // The group's own meetings are readable by members only.
  assert.equal((await db.query("select * from public.study_group_meetings")).rows.length, 0);
  await as(db, alice);
  assert.equal((await db.query("select * from public.study_group_meetings")).rows.length, 3);
});
