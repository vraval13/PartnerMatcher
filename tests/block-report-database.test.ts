/**
 * US-30 migration — real Postgres (PGlite) with RLS.
 *
 *   DB1: a block closes pending requests, cancels upcoming sessions and refuses
 *        new requests, messages and notes in both directions.
 *   DB2: the blocked list is private; unblocking restores normal permissions.
 *   DB3: one open report per reporter and student; reports are unreadable to
 *        students and available to administrators.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const admin = "33333333-3333-4333-8333-333333333333";
const accepted = "aaaaaaaa-0000-4000-8000-000000000001";
const pending = "aaaaaaaa-0000-4000-8000-000000000002";

async function setup() {
  const db = new PGlite();
  // Only the objects the migration builds on, with the same access rules.
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    insert into auth.users values ('${alice}'), ('${bob}'), ('${admin}');

    create type public.connection_status_enum as enum
      ('pending', 'accepted', 'rejected', 'blocked', 'cancelled');
    create table public.connections(
      id uuid primary key default gen_random_uuid(),
      requester_id uuid not null, receiver_id uuid not null,
      status public.connection_status_enum not null default 'pending'
    );
    create table public.connection_messages(
      id uuid primary key default gen_random_uuid(),
      connection_id uuid not null, sender_id uuid not null default auth.uid(),
      kind text not null default 'text', body text not null,
      created_at timestamptz not null default now()
    );
    create table public.session_notes(
      id uuid primary key default gen_random_uuid(), connection_id uuid not null
    );
    create table public.favorite_partners(user_id uuid not null, favorite_user_id uuid not null);
    create table public.matching_goals(id uuid primary key default gen_random_uuid(), user_id uuid);
    create table public.group_messages(
      id uuid primary key default gen_random_uuid(), sender_id uuid, body text
    );
    create table public.study_sessions(
      id uuid primary key default gen_random_uuid(), request_id uuid,
      requester_id uuid, receiver_id uuid,
      proposed_start timestamptz, proposed_end timestamptz,
      cancelled_at timestamptz, cancelled_by uuid, updated_at timestamptz
    );
    create table public.notices(user_id uuid, body text);

    create schema reminder_private;
    create function reminder_private.display_name(p_user uuid, p_fallback text) returns text
      language sql stable as $$ select coalesce(p_fallback, 'Student ' || left(p_user::text, 1)) $$;
    create function reminder_private.when_text(p_user uuid, a timestamptz, b timestamptz)
      returns text language sql stable as $$ select a::text $$;
    create function reminder_private.notify(
      p_user uuid, p_type text, p_title text, p_body text, p_meta jsonb
    ) returns void language sql as $$ insert into public.notices values (p_user, p_body) $$;

    grant select, insert, update on public.connections to authenticated;
    grant select, insert on public.connection_messages, public.session_notes,
      public.favorite_partners, public.group_messages to authenticated;
    grant select on public.matching_goals to authenticated;
    alter table public.connection_messages enable row level security;
    alter table public.session_notes enable row level security;
    alter table public.favorite_partners enable row level security;
    alter table public.matching_goals enable row level security;
    alter table public.group_messages enable row level security;
    create policy p on public.connection_messages to authenticated using (true) with check (true);
    create policy p on public.session_notes to authenticated using (true) with check (true);
    create policy p on public.favorite_partners to authenticated using (true) with check (true);
    create policy p on public.matching_goals to authenticated using (true);
    create policy p on public.group_messages to authenticated using (true) with check (true);

    insert into public.connections values
      ('${accepted}', '${alice}', '${bob}', 'accepted'),
      ('${pending}', '${bob}', '${alice}', 'pending');
    insert into public.study_sessions(request_id, requester_id, receiver_id, proposed_start, proposed_end)
      values ('${accepted}', '${alice}', '${bob}', now() + interval '1 day', now() + interval '2 days');
    insert into public.matching_goals(user_id) values ('${alice}'), ('${bob}');
    insert into public.favorite_partners values ('${alice}', '${bob}');
    insert into public.group_messages(sender_id, body) values ('${bob}', 'group hello');
    insert into public.connection_messages(connection_id, sender_id, body)
      values ('${accepted}', '${bob}', 'something rude');
  `);
  await db.exec(readFileSync("supabase/migrations/20261208000000_us30_block_report.sql", "utf8"));
  await db.exec(readFileSync("supabase/migrations/20261208100103_us30_report_updates.sql", "utf8"));
  await db.exec(`insert into public.app_admins(user_id) values ('${admin}')`);
  return db;
}

const as = (db: PGlite, user: string) =>
  db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${user}';`);

const rows = async (db: PGlite, sql: string) =>
  (await db.query(sql)).rows as Record<string, unknown>[];

const message = (db: PGlite, body: string) =>
  db.query("insert into public.connection_messages(connection_id, body) values ($1, $2)", [
    accepted,
    body,
  ]);

const request = (db: PGlite, from: string, to: string) =>
  db.query("insert into public.connections(requester_id, receiver_id) values ($1, $2)", [from, to]);

test("US-30: blocking and unblocking", async () => {
  const db = await setup();
  try {
    await as(db, alice);
    await db.query("select public.block_user($1)", [bob]);
    await db.query("select public.block_user($1)", [bob]); // idempotent

    // DB2: only the blocker sees the block.
    assert.equal((await rows(db, "select * from public.list_blocked_users()")).length, 1);
    assert.equal((await rows(db, "select * from public.user_blocks")).length, 1);
    // The blocker no longer sees the blocked student's group messages.
    assert.equal((await rows(db, "select * from public.group_messages")).length, 0);

    // DB1: both directions are refused.
    for (const [from, to] of [
      [bob, alice],
      [alice, bob],
    ]) {
      await as(db, from);
      await assert.rejects(request(db, from, to), /INTERACTION_BLOCKED/);
      await assert.rejects(message(db, "hi"), /row-level security/);
      await assert.rejects(
        db.query("insert into public.session_notes(connection_id) values ($1)", [accepted]),
        /row-level security/
      );
      assert.equal(
        (await rows(db, `select public.connection_is_open('${accepted}') as open`))[0].open,
        false
      );
    }
    await as(db, bob);
    assert.equal((await rows(db, "select * from public.user_blocks")).length, 0);
    // Alice's goal is hidden from Bob; Bob still sees his own.
    assert.deepEqual(await rows(db, "select user_id from public.matching_goals"), [
      { user_id: bob },
    ]);
    // Bob cannot lift Alice's block.
    await db.query("delete from public.user_blocks");
    await assert.rejects(request(db, bob, alice), /INTERACTION_BLOCKED/);

    await db.exec("reset role");
    // The pending request Bob had sent now reads as an ordinary decline.
    assert.equal(
      (await rows(db, `select status from public.connections where id = '${pending}'`))[0].status,
      "rejected"
    );
    assert.equal(
      (await rows(db, "select * from public.study_sessions where cancelled_at is not null")).length,
      1
    );
    const notices = await rows(db, "select * from public.notices");
    assert.equal(notices.length, 1);
    assert.equal(notices[0].user_id, bob);
    assert.equal((await rows(db, "select * from public.favorite_partners")).length, 0);

    // DB2: unblocking restores the normal rules.
    await as(db, alice);
    await db.query("delete from public.user_blocks where blocked_id = $1", [bob]);
    await as(db, bob);
    await message(db, "hello again");
    await request(db, bob, alice);
    assert.equal(
      (await rows(db, `select public.connection_is_open('${accepted}') as open`))[0].open,
      true
    );
  } finally {
    await db.close();
  }
});

test("US-30: reports are deduplicated and private", async () => {
  const db = await setup();
  const submit = async (reason: string, note: string | null) =>
    (
      await rows(
        db,
        `select public.submit_user_report('${bob}', '${reason}', ${note ? `'${note}'` : "null"}) as r`
      )
    )[0].r as { report_id: string; duplicate: boolean };
  try {
    await as(db, alice);
    const first = await submit("harassment", "rude");
    assert.equal(first.duplicate, false);
    const second = await submit("spam", null);
    assert.equal(second.duplicate, true);
    assert.equal(second.report_id, first.report_id);
    await assert.rejects(submit("nonsense", null), /check constraint/);
    // Reporting is separate from blocking.
    assert.equal((await rows(db, "select * from public.user_blocks")).length, 0);

    // Students, including the reporter, cannot read private report details or grant access.
    for (const user of [alice, bob]) {
      await as(db, user);
      await assert.rejects(rows(db, "select * from public.user_reports"), /permission denied/);
      await assert.rejects(rows(db, "select * from public.admin_list_reports()"), /NOT_ADMIN/);
      await assert.rejects(
        db.query("insert into public.app_admins(user_id) values ($1)", [user]),
        /permission denied/
      );
    }

    await as(db, admin);
    const reports = await rows(db, "select * from public.admin_list_reports('open')");
    assert.equal(reports.length, 1);
    assert.equal(reports[0].reporter_id, alice);
    assert.equal(reports[0].reason, "spam");
    assert.equal(reports[0].description, "rude");
    assert.deepEqual(
      (reports[0].evidence as { body: string }[]).map((m) => m.body),
      ["something rude"]
    );

    await db.query("select public.admin_resolve_report($1, 'reviewed')", [first.report_id]);
    await as(db, alice);
    assert.equal((await submit("safety", null)).duplicate, false);
  } finally {
    await db.close();
  }
});

test("US-30: only the reporter sees the outcome after an admin resolves a report", async () => {
  const db = await setup();
  const outcomes = () =>
    rows(db, "select id, reason, status, created_at, reviewed_at from public.user_reports");
  const submit = async (reason: string) => {
    const { rows: submitted } = await db.query<{ report: { report_id: string } }>(
      "select public.submit_user_report($1, $2, 'Reporter-only evidence') as report",
      [bob, reason]
    );
    return submitted[0].report.report_id;
  };
  try {
    await as(db, alice);
    const reviewedId = await submit("spam");
    assert.deepEqual(await outcomes(), []);
    await assert.rejects(
      db.query("select public.admin_resolve_report($1, 'reviewed')", [reviewedId]),
      /NOT_ADMIN/
    );

    await as(db, admin);
    await db.query("select public.admin_resolve_report($1, 'reviewed')", [reviewedId]);

    await as(db, alice);
    const reviewed = await outcomes();
    assert.equal(reviewed.length, 1);
    assert.equal(reviewed[0].id, reviewedId);
    assert.equal(reviewed[0].reason, "spam");
    assert.equal(reviewed[0].status, "reviewed");
    assert.ok(reviewed[0].reviewed_at);
    await assert.rejects(
      rows(db, "select description, evidence, reviewed_by from public.user_reports"),
      /permission denied/
    );
    await assert.rejects(
      db.query("update public.user_reports set status = 'dismissed' where id = $1", [reviewedId]),
      /permission denied/
    );
    const dismissedId = await submit("other");
    assert.deepEqual(await outcomes(), reviewed);

    await as(db, admin);
    await db.query("select public.admin_resolve_report($1, 'dismissed')", [dismissedId]);
    assert.deepEqual(await outcomes(), []);

    await as(db, alice);
    const resolved = await outcomes();
    assert.equal(resolved.length, 2);
    assert.equal(resolved.find(({ id }) => id === dismissedId)?.status, "dismissed");

    await as(db, bob);
    assert.deepEqual(await outcomes(), []);
    await db.exec("reset role; set role anon");
    await assert.rejects(outcomes(), /permission denied/);
  } finally {
    await db.close();
  }
});
