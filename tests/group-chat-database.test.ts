/**
 * US-28 group chat migration — real Postgres (PGlite) with RLS.
 *
 *   GDB1: only current members can read a group's messages, roster and markers
 *         (AC 1 — a student who is eligible but has not joined sees nothing).
 *   GDB2: members post only as themselves, only in their own groups, and only
 *         'text'/'call' kinds; joining writes the 'system' notice (AC 2).
 *   GDB3: messages are immutable and length-checked.
 *   GDB4: list_study_group_chats reports unread counts; markers are per user.
 *   GDB5: leaving and removal revoke reading, posting and listing (AC 4),
 *         and removal is owner-only.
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
const absent = "ffffffff-0000-4000-8000-00000000ffff";

function migration(suffix: string) {
  const file = readdirSync("supabase/migrations").find((f) => f.endsWith(suffix))!;
  return readFileSync(`supabase/migrations/${file}`, "utf8");
}

async function setup() {
  const db = new PGlite();
  // Minimal stand-ins for the parts of the schema US-21/US-28 depend on.
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    insert into auth.users values ('${alice}'), ('${bob}'), ('${eve}');

    create table public.matching_goals(
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade,
      display_name text,
      information_version smallint not null default 1,
      category text,
      subject_or_skill text,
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
  `);
  await db.exec(migration("_us21_group_study_sessions.sql"));
  await db.exec(migration("_us28_group_chat_video.sql"));
  return db;
}

const as = (db: PGlite, user: string) =>
  db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${user}';`);

/**
 * PGlite's `now()` only has millisecond resolution, so several statements in a
 * row can share one `created_at` — which would leave `order by created_at` to
 * the random-uuid tie-break. Advancing the clock after every write keeps the
 * thread in the order the test wrote it.
 */
const tick = (db: PGlite) => db.query("select pg_sleep(0.005)");

const send = async (
  db: PGlite,
  group: string,
  body: string,
  fields: Record<string, unknown> = {}
) => {
  const row = { group_id: group, body, ...fields };
  const cols = Object.keys(row);
  const result = await db.query(
    `insert into public.group_messages(${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
    Object.values(row)
  );
  await tick(db);
  return result;
};

const bodies = async (db: PGlite, group: string) =>
  (
    await db.query<{ body: string }>(
      "select body from public.group_messages where group_id = $1 order by created_at, id",
      [group]
    )
  ).rows.map((r) => r.body);

const visible = async (db: PGlite) =>
  (await db.query<{ n: number }>("select count(*)::int as n from public.group_messages")).rows[0].n;

const amMember = async (db: PGlite, group: string) =>
  (await db.query<{ ok: boolean }>("select public.is_study_group_member($1) as ok", [group]))
    .rows[0].ok;

test("US-28 group chat: membership-scoped RLS, immutability, unread counts and revocation", async () => {
  const db = await setup();
  try {
    // ── GDB2: creating the group announces it in the thread.
    await as(db, alice);
    const group = (
      await db.query<{ id: string }>("select public.create_study_group($1) as id", [goalA])
    ).rows[0].id;
    await tick(db);
    assert.deepEqual(await bodies(db, group), ["Alice A. started this study group."]);

    // ── GDB2: joining announces the new member to the group.
    await as(db, bob);
    await db.query("select public.join_study_group($1)", [group]);
    await tick(db);
    assert.deepEqual(await bodies(db, group), [
      "Alice A. started this study group.",
      "Bob B. joined the study group.",
    ]);

    // ── GDB1 (AC 1): eve is eligible to join but is not a member, so the chat
    // does not exist for her — no messages, no roster, no markers, no posting.
    await as(db, eve);
    assert.equal(await amMember(db, group), false);
    assert.equal(await visible(db), 0);
    assert.equal((await db.query("select * from public.study_group_members")).rows.length, 0);
    assert.equal((await db.query("select * from public.group_reads")).rows.length, 0);
    assert.equal((await db.query("select * from public.list_study_group_chats()")).rows.length, 0);
    await assert.rejects(send(db, group, "let me in"), /row-level security/);
    await assert.rejects(send(db, group, "spoofed", { sender_id: alice }), /row-level security/);
    await assert.rejects(
      db.query("insert into public.group_reads(group_id) values ($1)", [group]),
      /row-level security/
    );

    // ── GDB2 (AC 2): members post as themselves and see each other's messages.
    await as(db, alice);
    await send(db, group, "Shall we start with BFS?");
    await as(db, bob);
    await send(db, group, "Works for me.");
    await send(db, group, "Started a video call.", { kind: "call" });
    assert.equal(await visible(db), 5);
    await as(db, alice);
    assert.equal(await visible(db), 5);
    assert.equal(
      (await db.query("select * from public.study_group_members where group_id = $1", [group])).rows
        .length,
      2,
      "members can see the roster"
    );

    // ── GDB2: no spoofing another member, no forging group notices.
    await assert.rejects(send(db, group, "I am bob", { sender_id: bob }), /row-level security/);
    await assert.rejects(
      send(db, group, "Bob left.", { kind: "system", sender_id: alice }),
      /row-level security/
    );
    // An authorless line is refused by the insert policy (and by the
    // group_messages_author constraint behind it).
    await assert.rejects(send(db, group, "hi", { sender_id: null }), /row-level security/);

    // ── GDB3: immutable and length-checked.
    const edited = await db
      .query("update public.group_messages set body = 'edited'")
      .catch((e: Error) => e);
    assert.ok(edited instanceof Error, "update is not granted");
    const dropped = await db.query("delete from public.group_messages").catch((e: Error) => e);
    assert.ok(dropped instanceof Error, "delete is not granted");
    await assert.rejects(send(db, group, "   "), /check constraint/);
    await assert.rejects(send(db, group, "x".repeat(2001)), /check constraint/);

    // ── GDB4: alice has bob's three lines unread; her own do not count.
    type ChatRow = {
      group_id: string;
      created_by: string;
      participant_count: number;
      last_body: string;
      last_kind: string;
      unread_count: number;
    };
    let list = await db.query<ChatRow>("select * from public.list_study_group_chats()");
    assert.equal(list.rows.length, 1);
    assert.equal(list.rows[0].group_id, group);
    assert.equal(list.rows[0].created_by, alice);
    assert.equal(Number(list.rows[0].participant_count), 2);
    assert.equal(list.rows[0].last_kind, "call");
    assert.equal(Number(list.rows[0].unread_count), 3);

    // ── GDB4: marking read clears the count, and only for yourself.
    await db.query(
      `insert into public.group_reads(group_id, user_id, last_read_at) values ($1, $2, now() + interval '1 second')
       on conflict (group_id, user_id) do update set last_read_at = excluded.last_read_at`,
      [group, alice]
    );
    list = await db.query("select * from public.list_study_group_chats()");
    assert.equal(Number(list.rows[0].unread_count), 0);
    await assert.rejects(
      db.query("insert into public.group_reads(group_id, user_id) values ($1, $2)", [group, bob]),
      /row-level security/
    );
    await as(db, bob);
    assert.equal(
      (await db.query("update public.group_reads set last_read_at = '2000-01-01'")).affectedRows,
      0,
      "a member cannot move someone else's marker"
    );

    // ── GDB5 (AC 4): leaving revokes everything and tells the group.
    await db.query("select public.leave_study_group($1)", [group]);
    await tick(db);
    assert.equal(await amMember(db, group), false);
    assert.equal(await visible(db), 0);
    assert.equal((await db.query("select * from public.list_study_group_chats()")).rows.length, 0);
    await assert.rejects(send(db, group, "still here?"), /row-level security/);
    await assert.rejects(
      db.query("select public.leave_study_group($1)", [group]),
      /NOT_GROUP_MEMBER/
    );

    await as(db, alice);
    assert.deepEqual((await bodies(db, group)).slice(-1), ["Bob B. left the study group."]);
    assert.equal(
      (await db.query("select * from public.study_group_members where group_id = $1", [group])).rows
        .length,
      1
    );
    assert.equal(
      (await db.query<{ n: number }>("select participant_count as n from public.study_groups"))
        .rows[0].n,
      1
    );

    // ── GDB5 (AC 4): removal is owner-only, never yourself, members only.
    await as(db, bob);
    await db.query("select public.join_study_group($1)", [group]);
    await tick(db);
    await assert.rejects(
      db.query("select public.remove_study_group_member($1, $2)", [group, alice]),
      /NOT_GROUP_OWNER/
    );
    await as(db, alice);
    await assert.rejects(
      db.query("select public.remove_study_group_member($1, $2)", [group, alice]),
      /REMOVE_SELF_NOT_ALLOWED/
    );
    await assert.rejects(
      db.query("select public.remove_study_group_member($1, $2)", [group, eve]),
      /NOT_GROUP_MEMBER/
    );
    await assert.rejects(
      db.query("select public.remove_study_group_member($1, $2)", [absent, bob]),
      /GROUP_NOT_FOUND/
    );
    await db.query("select public.remove_study_group_member($1, $2)", [group, bob]);
    await tick(db);
    assert.deepEqual((await bodies(db, group)).slice(-1), [
      "Bob B. was removed from the study group.",
    ]);

    await as(db, bob);
    assert.equal(await amMember(db, group), false);
    assert.equal(await visible(db), 0);
    await assert.rejects(send(db, group, "let me back in"), /row-level security/);
    await assert.rejects(
      db.query("select public.leave_study_group($1)", [absent]),
      /GROUP_NOT_FOUND/
    );
  } finally {
    await db.close();
  }
});
