/**
 * Session notes migration — real Postgres (PGlite) with RLS.
 *
 *   NDB1: only the two participants can read a connection's notes.
 *   NDB2: notes are created only as yourself, only on accepted connections.
 *   NDB3: only the author can delete; notes cannot be edited.
 *   NDB4: table constraints bound sizes and the source value.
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
      session_topic text
    );
    insert into public.connections(id, requester_id, receiver_id, status) values
      ('${accepted}', '${alice}', '${bob}', 'accepted'),
      ('${pending}', '${alice}', '${bob}', 'pending');
    alter table public.connections enable row level security;
    grant select on public.connections to authenticated;
    create policy connections_read_participants on public.connections for select to authenticated
      using (requester_id = (select auth.uid()) or receiver_id = (select auth.uid()));
  `);
  const file = readdirSync("supabase/migrations").find((f) => f.endsWith("_session_notes.sql"))!;
  await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
  return db;
}

const as = (db: PGlite, user: string) =>
  db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${user}';`);

const add = (db: PGlite, connection: string, fields: Record<string, unknown> = {}) => {
  const row = { connection_id: connection, title: "Notes", summary: "We studied.", ...fields };
  const cols = Object.keys(row);
  return db.query(
    `insert into public.session_notes(${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning id`,
    Object.values(row)
  );
};

const count = async (db: PGlite) =>
  (await db.query<{ n: number }>("select count(*)::int as n from public.session_notes")).rows[0].n;

test("session notes: RLS, author-only delete and constraints", async () => {
  const db = await setup();
  try {
    // NDB2: participants can create notes on accepted connections; author defaults to themselves.
    await as(db, alice);
    const mine = (await add(db, accepted)).rows[0] as { id: string };
    await as(db, bob);
    const bobs = (
      await add(db, accepted, { action_items: JSON.stringify([{ task: "x", owner: "both" }]) })
    ).rows[0] as { id: string };

    // NDB2: no notes on pending connections, as someone else, or by outsiders.
    await as(db, alice);
    await assert.rejects(add(db, pending), /row-level security/);
    await assert.rejects(add(db, accepted, { author_id: bob }), /row-level security/);
    await as(db, eve);
    await assert.rejects(add(db, accepted), /row-level security/);

    // NDB1: participants see both notes; outsiders see none.
    assert.equal(await count(db), 0);
    await as(db, bob);
    assert.equal(await count(db), 2);
    await as(db, alice);
    assert.equal(await count(db), 2);

    // NDB3: no updates at all; deleting someone else's note affects nothing.
    await assert.rejects(
      db.query("update public.session_notes set title = 'hacked' where id = $1", [mine.id]),
      /permission denied/
    );
    await db.query("delete from public.session_notes where id = $1", [bobs.id]);
    assert.equal(await count(db), 2);
    await db.query("delete from public.session_notes where id = $1", [mine.id]);
    assert.equal(await count(db), 1);

    // NDB4: constraints.
    await assert.rejects(add(db, accepted, { title: "   " }), /check/);
    await assert.rejects(add(db, accepted, { summary: "x".repeat(2001) }), /check/);
    await assert.rejects(add(db, accepted, { source: "human" }), /check/);
    await assert.rejects(
      add(db, accepted, { topics: Array.from({ length: 9 }, (_, i) => `t${i}`) }),
      /check/
    );
    await assert.rejects(
      add(db, accepted, { action_items: JSON.stringify({ not: "array" }) }),
      /check/
    );
    await assert.rejects(add(db, accepted, { next_session: "x".repeat(601) }), /check/);
  } finally {
    await db.close();
  }
});
