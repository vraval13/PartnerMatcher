/**
 * US-20 student verification migration — real Postgres (PGlite) with RLS.
 *
 *   DB1: students can read only their own row, never token_hash, and cannot
 *        insert/update/delete (no self-verification).
 *   DB2: confirm_student_verification consumes a token exactly once, rejects
 *        expired tokens, and is callable only by the service role.
 *   DB3: one institutional mailbox verifies at most one account.
 *   DB4: verified_students only reports verifications that still match the
 *        profile's university, and only exposes the email domain.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { hashVerificationToken, createVerificationToken } from "../lib/verification/token";

const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const eve = "33333333-3333-4333-8333-333333333333";

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated;
    insert into auth.users values ('${alice}'), ('${bob}'), ('${eve}');

    create table public.profiles(user_id uuid primary key references auth.users(id), university text);
    insert into public.profiles values
      ('${alice}', 'New York University'), ('${bob}', 'NYU'), ('${eve}', 'Columbia University');
  `);
  const file = readdirSync("supabase/migrations").find((f) =>
    f.endsWith("_us20_student_verification.sql")
  )!;
  await db.exec(readFileSync(`supabase/migrations/${file}`, "utf8"));
  // Supabase's service_role bypasses RLS and has full table access.
  await db.exec(`
    alter role service_role bypassrls;
    grant all on public.student_verifications to service_role;
  `);
  return db;
}

const as = (db: PGlite, user: string) =>
  db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${user}';`);
const asService = (db: PGlite) => db.exec(`reset role; set role service_role;`);

async function savePending(
  db: PGlite,
  user: string,
  email: string,
  institution: string,
  expiresIn = "1 hour"
) {
  const { token, hash } = createVerificationToken();
  await asService(db);
  await db.query(
    `insert into public.student_verifications(user_id, pending_email, pending_institution, token_hash, token_expires_at, last_sent_at, send_count, send_window_started_at)
     values ($1, $2, $3, $4, now() + $5::interval, now(), 1, now())
     on conflict (user_id) do update set pending_email = excluded.pending_email,
       pending_institution = excluded.pending_institution, token_hash = excluded.token_hash,
       token_expires_at = excluded.token_expires_at`,
    [user, email, institution, hash, expiresIn]
  );
  return token;
}

const confirm = (db: PGlite, token: string) =>
  db.query<{ r: Record<string, string> }>("select public.confirm_student_verification($1) as r", [
    hashVerificationToken(token),
  ]);

test("US-20 DB: RLS, single-use confirmation, uniqueness and badge lookup", async () => {
  const db = await setup();
  try {
    const aliceToken = await savePending(db, alice, "ab123@nyu.edu", "New York University");

    // DB1: own row visible (without token_hash); other rows invisible.
    await as(db, alice);
    const own = await db.query<{ pending_email: string }>(
      "select pending_email from public.student_verifications"
    );
    assert.deepEqual(own.rows, [{ pending_email: "ab123@nyu.edu" }]);
    await assert.rejects(
      db.query("select token_hash from public.student_verifications"),
      /permission denied/
    );
    await as(db, bob);
    assert.equal(
      (await db.query("select user_id from public.student_verifications")).rows.length,
      0
    );

    // DB1: no self-verification through the table.
    await as(db, bob);
    await assert.rejects(
      db.query(
        "insert into public.student_verifications(user_id, verified_email, institution, verified_at) values ($1, 'x@nyu.edu', 'NYU', now())",
        [bob]
      ),
      /permission denied/
    );
    await as(db, alice);
    await assert.rejects(
      db.query("update public.student_verifications set verified_at = now()"),
      /permission denied/
    );
    await assert.rejects(db.query("delete from public.student_verifications"), /permission denied/);

    // DB2: students cannot call the confirm function directly.
    await assert.rejects(confirm(db, aliceToken), /permission denied/);

    // DB2: service role confirms once; the token is then consumed.
    await asService(db);
    const confirmed = (await confirm(db, aliceToken)).rows[0].r;
    assert.equal(confirmed.verified_email, "ab123@nyu.edu");
    assert.equal(confirmed.institution, "New York University");
    await assert.rejects(confirm(db, aliceToken), /VERIFICATION_TOKEN_INVALID/);
    const after = await db.query<Record<string, unknown>>(
      "select verified_email, verified_at is not null as verified, token_hash, pending_email from public.student_verifications where user_id = $1",
      [alice]
    );
    assert.deepEqual(after.rows[0], {
      verified_email: "ab123@nyu.edu",
      verified: true,
      token_hash: null,
      pending_email: null,
    });

    // DB2: expired tokens are rejected and leave the row untouched.
    const expired = await savePending(
      db,
      eve,
      "ev1@columbia.edu",
      "Columbia University",
      "-1 minute"
    );
    await assert.rejects(confirm(db, expired), /VERIFICATION_TOKEN_EXPIRED/);
    const eveRow = await db.query<{ verified_at: string | null }>(
      "select verified_at from public.student_verifications where user_id = $1",
      [eve]
    );
    assert.equal(eveRow.rows[0].verified_at, null);
    await assert.rejects(confirm(db, "not-a-token"), /VERIFICATION_TOKEN_INVALID/);

    // DB3: the same mailbox (any casing) can't verify a second account.
    const bobToken = await savePending(db, bob, "AB123@NYU.EDU", "NYU");
    await assert.rejects(confirm(db, bobToken), /VERIFICATION_EMAIL_IN_USE/);

    // DB4: badge lookup exposes only the domain, for current institutions.
    await as(db, eve);
    const badges = await db.query<{ user_id: string; email_domain: string }>(
      "select * from public.verified_students($1::uuid[])",
      [[alice, bob, eve]]
    );
    assert.deepEqual(badges.rows, [{ user_id: alice, email_domain: "nyu.edu" }]);

    // DB4: changing university (whitespace/case-insensitive) hides a stale badge.
    await db.exec("reset role");
    await db.query(
      "update public.profiles set university = '  new   york UNIVERSITY ' where user_id = $1",
      [alice]
    );
    await as(db, eve);
    assert.equal(
      (await db.query("select * from public.verified_students($1::uuid[])", [[alice]])).rows.length,
      1
    );
    await db.exec("reset role");
    await db.query(
      "update public.profiles set university = 'Columbia University' where user_id = $1",
      [alice]
    );
    await as(db, eve);
    assert.equal(
      (await db.query("select * from public.verified_students($1::uuid[])", [[alice]])).rows.length,
      0
    );

    // anon can't use the lookup at all.
    await db.exec("reset role; set role anon;");
    await assert.rejects(
      db.query("select * from public.verified_students($1::uuid[])", [[alice]]),
      /permission denied/
    );
  } finally {
    await db.close();
  }
});
