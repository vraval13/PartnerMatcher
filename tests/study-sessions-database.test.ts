import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const outsider = "33333333-3333-4333-8333-333333333333";
const aliceGoal = "aaaaaaaa-1111-4111-8111-111111111111";
const bobGoal = "bbbbbbbb-2222-4222-8222-222222222222";
const otherGoal = "aaaaaaaa-3333-4333-8333-333333333333";

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;

    insert into auth.users values ('${alice}'), ('${bob}'), ('${outsider}');
    create table public.profiles (
      user_id uuid primary key references auth.users(id),
      is_discoverable boolean not null default true,
      matching_paused boolean not null default false
    );
    create table public.matching_goals (
      id uuid primary key,
      user_id uuid not null references auth.users(id),
      category text,
      subject_or_skill_key text,
      archived_at timestamptz
    );
    create table public.connections (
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
    insert into public.profiles (user_id) select id from auth.users;
    insert into public.matching_goals values
      ('${aliceGoal}', '${alice}', 'skill_practice', 'spanish', null),
      ('${bobGoal}', '${bob}', 'skill_practice', 'spanish', null),
      ('${otherGoal}', '${alice}', 'skill_practice', 'french', null);
    grant select on public.matching_goals, public.profiles to authenticated;
    alter table public.connections enable row level security;
    grant select on public.connections to authenticated;
    grant update (status) on public.connections to authenticated;
    create policy connections_read on public.connections for select to authenticated
      using ((select auth.uid()) in (requester_id, receiver_id));
    create policy connections_accept on public.connections for update to authenticated
      using (receiver_id = (select auth.uid()) and status = 'pending')
      with check (receiver_id = (select auth.uid()) and status = 'accepted');
    insert into public.connections (
      requester_id, receiver_id, status, session_topic, proposed_start, proposed_end
    ) values ('${alice}', '${bob}', 'accepted', 'Existing course session',
              now() - interval '6 days', now() - interval '6 days' + interval '1 hour');
    insert into public.connections (requester_id, receiver_id, status, session_topic)
    values ('${alice}', '${bob}', 'accepted', 'Legacy request without a time');
  `);

  const migration = readdirSync("supabase/migrations").find((file) =>
    file.endsWith("_us18_study_sessions_us14_recurring_partners.sql")
  );
  assert.ok(migration);
  await db.exec(readFileSync(`supabase/migrations/${migration}`, "utf8"));
  return db;
}

async function asUser(db: PGlite, user: string) {
  await db.exec("reset role; set role authenticated;");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
}

async function createRequest(db: PGlite, t: string, reversed = false) {
  await db.exec("reset role");
  const {
    rows: [request],
  } = await db.query<{ id: string }>(
    `insert into public.connections (
       requester_id, receiver_id, status, session_topic, proposed_start, proposed_end,
       goal_id, candidate_goal_id
     ) values ($1, $2, 'pending', 'Spanish practice', $3::timestamptz, $3::timestamptz + interval '1 hour', $4, $5)
     returning id`,
    reversed ? [bob, alice, t, bobGoal, aliceGoal] : [alice, bob, t, aliceGoal, bobGoal]
  );
  return request.id;
}

async function accept(db: PGlite, request: string, user: string) {
  await asUser(db, user);
  await db.query("update public.connections set status = 'accepted' where id = $1", [request]);
  const {
    rows: [session],
  } = await db.query<{ id: string }>("select id from public.study_sessions where request_id = $1", [
    request,
  ]);
  assert.ok(session);
  return session.id;
}

async function report(db: PGlite, session: string, happened: boolean) {
  const {
    rows: [row],
  } = await db.query<{ result: { outcome_status: string } }>(
    "select public.record_session_outcome($1, $2) as result",
    [session, happened]
  );
  return row.result.outcome_status;
}

async function suggestions(db: PGlite, goal = aliceGoal) {
  return (await db.query("select * from public.recurring_practice_partners($1)", [goal])).rows;
}

test("US-18: accepted sessions are backfilled, restricted to participants, and reported once after ending", async (t) => {
  const db = await setup();
  t.after(() => db.close());

  await asUser(db, alice);
  const { rows } = await db.query<{ id: string; outcome_status: string }>(
    "select id, outcome_status from public.study_sessions"
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].outcome_status, "unreported");
  const session = rows[0].id;

  await asUser(db, outsider);
  assert.equal((await db.query("select * from public.study_sessions")).rows.length, 0);
  await assert.rejects(report(db, session, true), /SESSION_NOT_FOUND/);
  await db.exec("reset role; set role anon;");
  await assert.rejects(report(db, session, true), /permission denied/);

  await asUser(db, alice);
  assert.equal(await report(db, session, true), "awaiting_other");
  await assert.rejects(report(db, session, false), /OUTCOME_ALREADY_RECORDED/);
  await assert.rejects(
    db.query("update public.study_sessions set outcome_status = 'completed' where id = $1", [
      session,
    ]),
    /permission denied/
  );
  await assert.rejects(
    db.query(
      "insert into public.session_outcomes(session_id, reporter_id, happened) values ($1, $2, true)",
      [session, bob]
    ),
    /permission denied/
  );

  await asUser(db, bob);
  assert.equal((await db.query("select * from public.session_outcomes")).rows.length, 0);
  assert.equal(await report(db, session, true), "completed");
  assert.deepEqual((await db.query("select happened from public.session_outcomes")).rows, [
    { happened: true },
  ]);

  const future = await createRequest(db, "2100-01-01T00:00:00Z");
  await asUser(db, alice);
  assert.equal(
    (await db.query("select id from public.study_sessions where request_id = $1", [future])).rows
      .length,
    0
  );
  await assert.rejects(report(db, await accept(db, future, bob), true), /SESSION_NOT_ENDED/);
});

test("US-18 and US-14: conflicting or negative outcomes stay out of same-skill practice history", async (t) => {
  const db = await setup();
  t.after(() => db.close());

  async function finish(time: string, second: boolean, reversed = false, first = true) {
    const request = await createRequest(db, time, reversed);
    const receiver = reversed ? alice : bob;
    const session = await accept(db, request, receiver);
    assert.equal(await report(db, session, first), "awaiting_other");
    await asUser(db, reversed ? bob : alice);
    return report(db, session, second);
  }

  assert.equal(await finish("2020-01-01T00:00:00Z", false), "needs_verification");
  assert.equal(await finish("2020-01-02T00:00:00Z", false, false, false), "not_completed");
  assert.equal(await finish("2020-01-03T00:00:00Z", true), "completed");
  assert.deepEqual(await suggestions(db), []);

  // An identical scheduled window cannot count as a second practice session.
  assert.equal(await finish("2020-01-03T00:00:00Z", true, true), "completed");
  await asUser(db, alice);
  assert.deepEqual(await suggestions(db), []);

  assert.equal(await finish("2020-01-04T00:00:00Z", true, true), "completed");
  await asUser(db, alice);
  assert.deepEqual(await suggestions(db), [{ partner_id: bob, completed_sessions: 2 }]);
  assert.deepEqual(await suggestions(db, otherGoal), []);
  await asUser(db, outsider);
  assert.deepEqual(await suggestions(db), []);
  await asUser(db, bob);
  assert.deepEqual(await suggestions(db, bobGoal), [{ partner_id: alice, completed_sessions: 2 }]);

  for (const partner of [alice, bob]) {
    await db.exec("reset role");
    await db.query("update public.profiles set matching_paused = true where user_id = $1", [
      partner,
    ]);
    await asUser(db, alice);
    assert.deepEqual(await suggestions(db), []);
    await db.exec("reset role");
    await db.query("update public.profiles set matching_paused = false where user_id = $1", [
      partner,
    ]);
  }
});
