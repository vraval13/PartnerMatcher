/**
 * US-20 Verify Student Identity — API behaviour with an in-memory store and mailer.
 *
 *   AC1: a valid institutional email → a single-use verification link is sent.
 *   AC2: completing a valid link → the profile is marked verified.
 *   AC3: an email outside the institution's domain → rejected, not verified.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ConfirmError,
  MAX_SENDS_PER_DAY,
  RESEND_COOLDOWN_MS,
  buildStatus,
  confirmVerification,
  fetchVerifiedStudents,
  getVerificationStatus,
  requestVerification,
  type VerificationRow,
  type VerificationStore,
} from "../lib/verification/http";
import { checkInstitutionEmail, domainRequirement } from "../lib/verification/institutions";
import { hashVerificationToken, isWellFormedToken } from "../lib/verification/token";
import {
  EmailNotConfiguredError,
  createMailer,
  renderVerificationEmail,
  smtpConfig,
  type Mailer,
  type VerificationEmail,
} from "../lib/verification/mailer";
import type { SupabaseClient } from "@supabase/supabase-js";

const alice = { id: "11111111-1111-4111-8111-111111111111", email: "alice@gmail.com" };
const bob = { id: "22222222-2222-4222-8222-222222222222", email: "bob@nyu.edu" };
const t0 = new Date("2026-12-01T12:00:00Z");
const later = (ms: number) => new Date(t0.getTime() + ms);

type Row = VerificationRow & { token_hash: string | null };

function fakeStore(universities: Record<string, string | null>) {
  const rows = new Map<string, Row>();
  const empty = (userId: string): Row => ({
    user_id: userId,
    verified_email: null,
    institution: null,
    verified_at: null,
    pending_email: null,
    pending_institution: null,
    token_hash: null,
    token_expires_at: null,
    last_sent_at: null,
    send_count: 0,
    send_window_started_at: null,
  });
  let clock = t0;
  const store: VerificationStore & { rows: Map<string, Row>; setNow(d: Date): void } = {
    rows,
    setNow(d) {
      clock = d;
    },
    async profile(userId) {
      return userId in universities
        ? { university: universities[userId], full_name: "Test" }
        : null;
    },
    async get(userId) {
      const row = rows.get(userId);
      if (!row) return null;
      const { token_hash: _hidden, ...visible } = row;
      void _hidden;
      return visible;
    },
    async emailVerifiedByAnotherUser(email, userId) {
      return [...rows.values()].some(
        (r) => r.user_id !== userId && r.verified_at && r.verified_email?.toLowerCase() === email
      );
    },
    async savePending(userId, write) {
      rows.set(userId, { ...(rows.get(userId) ?? empty(userId)), ...write });
    },
    async clearPending(userId, restore) {
      const row = rows.get(userId);
      if (row)
        rows.set(userId, {
          ...row,
          ...restore,
          pending_email: null,
          pending_institution: null,
          token_hash: null,
          token_expires_at: null,
        });
    },
    // Mirrors public.confirm_student_verification().
    async confirm(tokenHash) {
      const row = [...rows.values()].find((r) => r.token_hash === tokenHash);
      if (!row) throw new ConfirmError("VERIFICATION_TOKEN_INVALID");
      if (new Date(row.token_expires_at!) <= clock)
        throw new ConfirmError("VERIFICATION_TOKEN_EXPIRED");
      if (
        [...rows.values()].some(
          (o) =>
            o.user_id !== row.user_id &&
            o.verified_at &&
            o.verified_email?.toLowerCase() === row.pending_email?.toLowerCase()
        )
      )
        throw new ConfirmError("VERIFICATION_EMAIL_IN_USE");
      const result = {
        verified_email: row.pending_email!,
        institution: row.pending_institution!,
        verified_at: clock.toISOString(),
      };
      rows.set(row.user_id, {
        ...row,
        ...result,
        pending_email: null,
        pending_institution: null,
        token_hash: null,
        token_expires_at: null,
      });
      return result;
    },
  };
  return store;
}

function fakeMailer(fail?: Error) {
  const sent: VerificationEmail[] = [];
  const mailer: Mailer & { sent: VerificationEmail[] } = {
    sent,
    async send(message) {
      if (fail) throw fail;
      sent.push(message);
      return "smtp";
    },
  };
  return mailer;
}

const post = (body: unknown) =>
  new Request("http://localhost/api/v1/verification", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const tokenFrom = (link: string) => new URL(link).searchParams.get("token")!;

test("AC1 + AC2: institutional email gets a single-use link that marks the profile verified", async () => {
  const store = fakeStore({ [alice.id]: "New York University" });
  const mailer = fakeMailer();
  const response = await requestVerification(alice, post({ email: "  AB123@NYU.edu " }), {
    store,
    mailer,
    baseUrl: "https://partnermatcher.example/",
    now: t0,
  });
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.delivery, "smtp");
  assert.equal(body.status.state, "pending");
  assert.equal(body.status.pending.email, "ab123@nyu.edu");
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");

  // AC1: exactly one email, to the normalised address, with a link to the confirm page.
  assert.equal(mailer.sent.length, 1);
  const [email] = mailer.sent;
  assert.equal(email.to, "ab123@nyu.edu");
  assert.equal(email.institution, "New York University");
  assert.match(email.link, /^https:\/\/partnermatcher\.example\/verify-student\?token=/);
  const token = tokenFrom(email.link);
  assert.ok(isWellFormedToken(token));

  // Only the hash is stored, never the token itself.
  const stored = store.rows.get(alice.id)!;
  assert.equal(stored.token_hash, hashVerificationToken(token));
  assert.ok(!JSON.stringify(stored).includes(token));
  assert.equal(stored.token_expires_at, later(60 * 60 * 1000).toISOString());

  // Not verified yet.
  const before = await getVerificationStatus(alice, store, t0);
  assert.equal((await before.json()).status.state, "pending");

  // AC2: completing the link marks the profile verified.
  const confirmReq = () =>
    new Request("http://localhost/api/v1/verification/confirm", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  const confirmed = await confirmVerification(confirmReq(), { store });
  assert.equal(confirmed.status, 200);
  assert.deepEqual((await confirmed.json()).verified, {
    email: "ab123@nyu.edu",
    domain: "nyu.edu",
    institution: "New York University",
    verified_at: t0.toISOString(),
  });
  const status = (await (await getVerificationStatus(alice, store, t0)).json()).status;
  assert.equal(status.state, "verified");
  assert.equal(status.verified.domain, "nyu.edu");

  // Single use: the same link can't be used again.
  const reused = await confirmVerification(confirmReq(), { store });
  assert.equal(reused.status, 400);
  assert.equal((await reused.json()).code, "VERIFICATION_TOKEN_INVALID");

  // Re-requesting the address that is already verified is refused.
  const again = await requestVerification(alice, post({ email: "ab123@nyu.edu" }), {
    store,
    mailer,
    baseUrl: "http://localhost",
    now: later(RESEND_COOLDOWN_MS + 1),
  });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, "ALREADY_VERIFIED");
});

test("AC3: emails outside the institution's domain are rejected and nothing is stored", async () => {
  const store = fakeStore({ [alice.id]: "NYU" });
  const mailer = fakeMailer();
  for (const email of [
    "alice@gmail.com",
    "ab123@columbia.edu",
    "ab123@nyu.edu.evil.com",
    "ab123@notnyu.edu",
    "ab123@alumni.nyu.edu",
  ]) {
    const response = await requestVerification(alice, post({ email }), {
      store,
      mailer,
      baseUrl: "http://localhost",
      now: t0,
    });
    assert.equal(response.status, 422, email);
    const body = await response.json();
    assert.equal(body.code, "EMAIL_DOMAIN_MISMATCH", email);
    assert.match(body.error, /@nyu\.edu/);
  }
  assert.equal(mailer.sent.length, 0);
  assert.equal(store.rows.size, 0);
  const status = (await (await getVerificationStatus(alice, store, t0)).json()).status;
  assert.equal(status.state, "unverified");
  assert.equal(status.verified, null);
});

test("AC3: input validation and missing university", async () => {
  const mailer = fakeMailer();
  const store = fakeStore({ [alice.id]: "NYU", [bob.id]: null });
  const deps = { store, mailer, baseUrl: "http://localhost", now: t0 };

  assert.equal((await requestVerification(null, post({ email: "a@nyu.edu" }), deps)).status, 401);
  assert.equal((await requestVerification(alice, post("{oops"), deps)).status, 400);
  const invalid = await requestVerification(alice, post({ email: "not-an-email" }), deps);
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).code, "INVALID_EMAIL");
  const noUni = await requestVerification(bob, post({ email: "bob@nyu.edu" }), deps);
  assert.equal(noUni.status, 409);
  assert.equal((await noUni.json()).code, "UNIVERSITY_REQUIRED");
  assert.equal(mailer.sent.length, 0);
});

test("unknown institutions accept academic domains only", () => {
  assert.deepEqual(domainRequirement("Université de Montréal"), { kind: "academic" });
  for (const ok of ["s1@umontreal.edu", "s1@cs.ox.ac.uk", "s1@uni.edu.au"])
    assert.equal(checkInstitutionEmail(ok, "Some College").ok, true, ok);
  for (const bad of ["s1@gmail.com", "s1@company.com", "s1@alumni.college.edu", "s1@education.com"])
    assert.equal(checkInstitutionEmail(bad, "Some College").ok, false, bad);
  // Known institutions: aliases and departmental subdomains.
  assert.equal(checkInstitutionEmail("x@stern.nyu.edu", "NYU Tandon").ok, true);
  assert.equal(checkInstitutionEmail("x@columbia.edu", "the Columbia University").ok, true);
  assert.equal(checkInstitutionEmail("x@nyu.edu", "Columbia University").ok, false);
});

test("expired and malformed links do not verify", async () => {
  const store = fakeStore({ [alice.id]: "NYU" });
  const mailer = fakeMailer();
  await requestVerification(alice, post({ email: "ab123@nyu.edu" }), {
    store,
    mailer,
    baseUrl: "http://localhost",
    now: t0,
  });
  const token = tokenFrom(mailer.sent[0].link);
  store.setNow(later(60 * 60 * 1000 + 1));
  const expired = await confirmVerification(
    new Request("http://x", { method: "POST", body: JSON.stringify({ token }) }),
    { store }
  );
  assert.equal(expired.status, 410);
  assert.equal((await expired.json()).code, "VERIFICATION_TOKEN_EXPIRED");
  assert.equal(store.rows.get(alice.id)!.verified_at, null);

  for (const body of [JSON.stringify({ token: "short" }), JSON.stringify({}), "nope"]) {
    const response = await confirmVerification(new Request("http://x", { method: "POST", body }), {
      store,
    });
    assert.equal(response.status, 400);
  }
});

test("resend cool-down, daily cap, and failed delivery give the attempt back", async () => {
  const store = fakeStore({ [alice.id]: "NYU" });
  const mailer = fakeMailer();
  const send = (now: Date, m: Mailer = mailer) =>
    requestVerification(alice, post({ email: "ab123@nyu.edu" }), {
      store,
      mailer: m,
      baseUrl: "http://localhost",
      now,
    });

  assert.equal((await send(t0)).status, 202);
  const cooling = await send(later(10_000));
  assert.equal(cooling.status, 429);
  assert.equal((await cooling.json()).code, "RATE_LIMITED");

  // A new link replaces the old one.
  const firstToken = tokenFrom(mailer.sent[0].link);
  for (let i = 1; i < MAX_SENDS_PER_DAY; i++)
    assert.equal((await send(later(i * (RESEND_COOLDOWN_MS + 1)))).status, 202);
  assert.notEqual(store.rows.get(alice.id)!.token_hash, hashVerificationToken(firstToken));

  const capped = await send(later(MAX_SENDS_PER_DAY * (RESEND_COOLDOWN_MS + 1)));
  assert.equal(capped.status, 429);
  assert.equal((await capped.json()).code, "DAILY_LIMIT");
  assert.equal(mailer.sent.length, MAX_SENDS_PER_DAY);

  // The window resets after 24 hours.
  assert.equal((await send(later(25 * 60 * 60 * 1000))).status, 202);

  // SMTP failure: the stored link is dropped and the counters restored.
  const fresh = fakeStore({ [alice.id]: "NYU" });
  const failing = await requestVerification(alice, post({ email: "ab123@nyu.edu" }), {
    store: fresh,
    mailer: fakeMailer(new Error("SMTP down")),
    baseUrl: "http://localhost",
    now: t0,
  });
  assert.equal(failing.status, 502);
  assert.equal((await failing.json()).code, "EMAIL_SEND_FAILED");
  const row = fresh.rows.get(alice.id)!;
  assert.equal(row.token_hash, null);
  assert.equal(row.send_count, 0);
  assert.equal(row.last_sent_at, null);

  const notConfigured = await requestVerification(alice, post({ email: "ab123@nyu.edu" }), {
    store: fresh,
    mailer: fakeMailer(new EmailNotConfiguredError()),
    baseUrl: "http://localhost",
    now: t0,
  });
  assert.equal(notConfigured.status, 503);
  assert.equal((await notConfigured.json()).code, "EMAIL_NOT_CONFIGURED");
});

test("one institutional mailbox verifies only one account", async () => {
  const store = fakeStore({ [alice.id]: "NYU", [bob.id]: "NYU" });
  const mailer = fakeMailer();
  await requestVerification(alice, post({ email: "ab123@nyu.edu" }), {
    store,
    mailer,
    baseUrl: "http://localhost",
    now: t0,
  });
  await confirmVerification(
    new Request("http://x", {
      method: "POST",
      body: JSON.stringify({ token: tokenFrom(mailer.sent[0].link) }),
    }),
    { store }
  );
  const taken = await requestVerification(bob, post({ email: "AB123@nyu.edu" }), {
    store,
    mailer,
    baseUrl: "http://localhost",
    now: t0,
  });
  assert.equal(taken.status, 409);
  assert.equal((await taken.json()).code, "EMAIL_IN_USE");
  assert.equal(mailer.sent.length, 1);
});

test("status: stale institution, suggestion and store outage", async () => {
  const verifiedRow: VerificationRow = {
    user_id: alice.id,
    verified_email: "ab123@nyu.edu",
    institution: "NYU",
    verified_at: t0.toISOString(),
    pending_email: null,
    pending_institution: null,
    token_expires_at: null,
    last_sent_at: t0.toISOString(),
    send_count: 1,
    send_window_started_at: t0.toISOString(),
  };
  // Same institution, different spacing/case → still verified.
  assert.equal(buildStatus("  nyu ", verifiedRow, alice.email, later(1)).state, "verified");
  // Profile now names another university → badge no longer applies.
  const moved = buildStatus(
    "Columbia University",
    verifiedRow,
    alice.email,
    later(RESEND_COOLDOWN_MS)
  );
  assert.equal(moved.state, "unverified");
  assert.equal(moved.previous_institution, "NYU");
  assert.equal(moved.resend_available_at, null);
  // Sign-in email suggested when it already qualifies.
  assert.equal(buildStatus("NYU", null, bob.email, t0).suggested_email, "bob@nyu.edu");
  assert.equal(buildStatus("NYU", null, alice.email, t0).suggested_email, null);

  const broken = {
    ...fakeStore({}),
    get: async () => Promise.reject(new Error("relation missing")),
  };
  const response = await getVerificationStatus(alice, broken, t0);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "VERIFICATION_UNAVAILABLE");
});

test("badge lookup tolerates a missing migration and malformed rows", async () => {
  const fakeDb = (rpc: () => Promise<unknown>) => ({ rpc }) as unknown as SupabaseClient;
  const ok = await fetchVerifiedStudents(
    fakeDb(async () => ({
      data: [{ user_id: alice.id, email_domain: "nyu.edu" }, { user_id: 5 }, null],
      error: null,
    })),
    [alice.id, alice.id, bob.id]
  );
  assert.deepEqual([...ok], [[alice.id, "nyu.edu"]]);
  const missing = await fetchVerifiedStudents(
    fakeDb(async () => ({ data: null, error: { message: "function does not exist" } })),
    [alice.id]
  );
  assert.equal(missing.size, 0);
  const thrown = await fetchVerifiedStudents(
    fakeDb(async () => {
      throw new Error("network");
    }),
    [alice.id]
  );
  assert.equal(thrown.size, 0);
  assert.equal(
    (
      await fetchVerifiedStudents(
        fakeDb(async () => assert.fail()),
        []
      )
    ).size,
    0
  );
});

test("mailer: SMTP config, console fallback in development, error in production", async () => {
  assert.equal(smtpConfig({ SMTP_HOST: "smtp.example.com" } as unknown as NodeJS.ProcessEnv), null);
  assert.deepEqual(
    smtpConfig({
      SMTP_HOST: "smtp.resend.com",
      SMTP_PORT: "465",
      SMTP_USER: "resend",
      SMTP_PASS: "secret",
      SMTP_FROM: "PartnerMatcher <no-reply@example.com>",
    } as unknown as NodeJS.ProcessEnv),
    {
      host: "smtp.resend.com",
      port: 465,
      secure: true,
      user: "resend",
      pass: "secret",
      from: "PartnerMatcher <no-reply@example.com>",
    }
  );
  const message: VerificationEmail = {
    to: "ab123@nyu.edu",
    link: "http://localhost/verify-student?token=abc",
    studentName: "<Alice>",
    institution: "NYU",
    expiresInMinutes: 60,
  };
  const original = console.info;
  console.info = () => undefined;
  try {
    assert.equal(
      await createMailer({ NODE_ENV: "development" } as unknown as NodeJS.ProcessEnv).send(message),
      "console"
    );
  } finally {
    console.info = original;
  }
  await assert.rejects(
    createMailer({ NODE_ENV: "production" } as unknown as NodeJS.ProcessEnv).send(message),
    EmailNotConfiguredError
  );
  const rendered = renderVerificationEmail(message);
  assert.match(rendered.text, /verify-student\?token=abc/);
  assert.ok(rendered.html.includes("&#60;Alice&#62;"));
  assert.ok(!rendered.html.includes("<Alice>"));
});
