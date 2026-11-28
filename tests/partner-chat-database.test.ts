/**
 * Partner chat migration — real Postgres (PGlite) with RLS.
 *
 *   DB1: only the two participants can read a conversation's messages.
 *   DB2: messages can be sent only as yourself, only on accepted connections.
 *   DB3: messages are immutable; body length is enforced by the table.
 *   DB4: read markers are per user; list_conversations reports unread counts,
 *        the partner's marker, and only accepted connections.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const eve = "33333333-3333-4333-8333-333333333333";
const accepted = "aaaaaaaa-0000-4000-8000-000000000001";
const pending = "aaaaaaaa-0000-4000-8000-000000000002";
const cancelled = "aaaaaaaa-0000-4000-8000-000000000003";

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
    insert into auth.users values ('${alice}'), ('${bob}'), ('${eve}');

    create table public.connections(
      id uuid primary key default gen_random_uuid(),
      requester_id uuid not null references auth.users(id),
      receiver_id uuid not null references auth.users(id),
      status text not null,
      session_topic text,
      updated_at timestamptz not null default now()
    );
    insert into public.connections(id, requester_id, receiver_id, status, session_topic, updated_at) values
      ('${accepted}', '${alice}', '${bob}', 'accepted', 'Graphs', '2026-11-27T10:00:00Z'),
      ('${pending}', '${alice}', '${bob}', 'pending', null, '2026-11-27T11:00:00Z'),
      ('${cancelled}', '${bob}', '${alice}', 'cancelled', null, '2026-11-27T12:00:00Z');
    alter table public.connections enable row level security;
    grant select on public.connections to authenticated;
    create policy connections_read_participants on public.connections for select to authenticated
      using (requester_id = (select auth.uid()) or receiver_id = (select auth.uid()));
  `);
  const file = readdirSync("supabase/migrations").find((f) => f.endsWith("_partner_chat.sql"))!;
  await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
  return db;
}

const as = (db: PGlite, user: string) =>
  db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${user}';`);

const send = (db: PGlite, connection: string, body: string, sender?: string) =>
  sender
    ? db.query(
        "insert into public.connection_messages(connection_id, sender_id, body) values ($1, $2, $3)",
        [connection, sender, body]
      )
    : db.query("insert into public.connection_messages(connection_id, body) values ($1, $2)", [
        connection,
        body,
      ]);

test("partner chat: RLS, immutability and conversation list", async () => {
  const db = await setup();
  try {
    // DB2: participants can send on accepted connections (sender defaults to auth.uid()).
    await as(db, alice);
    await send(db, accepted, "hi bob");
    await as(db, bob);
    await send(db, accepted, "hey alice");
    await send(db, accepted, "ready at 5?");

    // DB2: no messages on pending / cancelled connections.
    await as(db, alice);
    await assert.rejects(send(db, pending, "too early"), /row-level security/);
    await assert.rejects(send(db, cancelled, "too late"), /row-level security/);
    // DB2: no spoofing the sender, no posting into other people's chats.
    await assert.rejects(send(db, accepted, "I am bob", bob), /row-level security/);
    await as(db, eve);
    await assert.rejects(send(db, accepted, "intruder"), /row-level security/);
    await assert.rejects(send(db, accepted, "intruder", eve), /row-level security/);

    // DB1: eve sees nothing; participants see the whole thread.
    assert.equal((await db.query("select * from public.connection_messages")).rows.length, 0);
    await as(db, bob);
    const thread = await db.query<{ body: string }>(
      "select body from public.connection_messages where connection_id = $1 order by created_at, id",
      [accepted]
    );
    assert.equal(thread.rows.length, 3);

    // DB3: immutable and length-checked.
    const updated = await db
      .query("update public.connection_messages set body = 'edited'")
      .catch((e: Error) => e);
    assert.ok(updated instanceof Error, "update is not granted");
    const deleted = await db.query("delete from public.connection_messages").catch((e: Error) => e);
    assert.ok(deleted instanceof Error, "delete is not granted");
    await assert.rejects(send(db, accepted, "   "), /check constraint/);
    await assert.rejects(send(db, accepted, "x".repeat(2001)), /check constraint/);

    // DB4: alice has 2 unread from bob; bob has read nothing of alice's yet.
    await as(db, alice);
    let list = await db.query<{
      connection_id: string;
      partner_id: string;
      last_body: string;
      unread_count: number;
      partner_last_read_at: string | null;
    }>("select * from public.list_conversations()");
    assert.equal(list.rows.length, 1, "only accepted connections are listed");
    assert.equal(list.rows[0].connection_id, accepted);
    assert.equal(list.rows[0].partner_id, bob);
    assert.equal(Number(list.rows[0].unread_count), 2);
    assert.equal(list.rows[0].partner_last_read_at, null);

    // DB4: marking read clears the count; bob then sees alice's marker.
    await db.query(
      "insert into public.connection_reads(connection_id, last_read_at) values ($1, now() + interval '1 second')",
      [accepted]
    );
    list = await db.query("select * from public.list_conversations()");
    assert.equal(Number(list.rows[0].unread_count), 0);
    // Upsert path used by the API.
    await db.query(
      `insert into public.connection_reads(connection_id, user_id, last_read_at) values ($1, $2, now() + interval '2 seconds')
       on conflict (connection_id, user_id) do update set last_read_at = excluded.last_read_at`,
      [accepted, alice]
    );
    // Nobody can write someone else's marker.
    await assert.rejects(
      db.query("insert into public.connection_reads(connection_id, user_id) values ($1, $2)", [
        accepted,
        bob,
      ]),
      /row-level security/
    );

    await as(db, bob);
    list = await db.query("select * from public.list_conversations()");
    assert.equal(list.rows[0].partner_id, alice);
    assert.equal(Number(list.rows[0].unread_count), 1, "bob has not read alice's first message");
    assert.notEqual(list.rows[0].partner_last_read_at, null);
    // Bob can't move alice's marker.
    const moved = await db.query(
      "update public.connection_reads set last_read_at = '2000-01-01' where user_id = $1",
      [alice]
    );
    assert.equal(moved.affectedRows, 0);

    await as(db, eve);
    assert.equal((await db.query("select * from public.list_conversations()")).rows.length, 0);
    assert.equal((await db.query("select * from public.connection_reads")).rows.length, 0);
  } finally {
    await db.close();
  }
});
