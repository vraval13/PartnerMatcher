/**
 * Partner chat & live meetings — HTTP handlers
 *
 *   CH1: conversations require sign-in and carry partner names + unread totals.
 *   CH2: a thread is visible only to its two participants; pages ascend and
 *        report has_more; the partner's read marker is returned.
 *   CH3: sending requires an accepted connection, a non-empty body of at most
 *        2000 chars, and is rate limited; the body is normalized.
 *   CH4: call tokens are only signed for participants of accepted connections,
 *        grant exactly one room, and need LiveKit to be configured.
 *   CH5: shared helpers merge realtime echoes without duplicates.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { TokenVerifier } from "livekit-server-sdk";
import { getThread, listConversations, markThreadRead, sendMessage } from "../lib/chat/http";
import { createCallToken, liveKitConfigFromEnv } from "../lib/chat/call";
import {
  callRoomName,
  mergeMessages,
  normalizeMessage,
  type ChatMessage,
} from "../lib/chat/shared";

const me = "11111111-1111-4111-8111-111111111111";
const partner = "22222222-2222-4222-8222-222222222222";
const stranger = "33333333-3333-4333-8333-333333333333";
const connId = "44444444-4444-4444-8444-444444444444";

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
        return new Response(JSON.stringify(lookup(call) ?? null), {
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

const connection = (status = "accepted", requester = me, receiver = partner) => [
  { id: connId, requester_id: requester, receiver_id: receiver, status, session_topic: "Graphs" },
];
const names = [
  { user_id: me, display_name: "Me Myself" },
  { user_id: partner, display_name: "Pat Partner" },
];
const msg = (n: number, sender = partner): ChatMessage => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  connection_id: connId,
  sender_id: sender,
  kind: "text",
  body: `message ${n}`,
  created_at: new Date(Date.UTC(2026, 10, 28, 12, n)).toISOString(),
});
const post = (value: unknown) =>
  new Request("http://localhost/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof value === "string" ? value : JSON.stringify(value),
  });
const table = (c: Call) => c.url.pathname.split("/").pop();

// ── CH1 ──────────────────────────────────────────────────────────────────────

test("CH1: conversations need sign-in", async () => {
  const res = await listConversations(db(() => null, { signedIn: false }));
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
});

test("CH1: conversations include partner names, last message and unread totals", async () => {
  const res = await listConversations(
    db((c) => {
      if (table(c) === "list_conversations")
        return [
          {
            connection_id: connId,
            partner_id: partner,
            session_topic: "Graphs",
            connected_at: "2026-11-27T10:00:00Z",
            last_body: "see you at 5",
            last_kind: "text",
            last_sender_id: partner,
            last_at: "2026-11-28T10:00:00Z",
            unread_count: "3",
            partner_last_read_at: null,
          },
          {
            connection_id: stranger,
            partner_id: stranger,
            session_topic: null,
            connected_at: "2026-11-26T10:00:00Z",
            last_body: null,
            last_kind: null,
            last_sender_id: null,
            last_at: null,
            unread_count: 0,
            partner_last_read_at: null,
          },
        ];
      if (table(c) === "matching_goals") return names;
    })
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.unread_total, 3);
  assert.equal(data.conversations[0].partner_name, "Pat Partner");
  assert.equal(data.conversations[0].unread_count, 3);
  assert.deepEqual(data.conversations[0].last_message, {
    body: "see you at 5",
    kind: "text",
    sender_id: partner,
    created_at: "2026-11-28T10:00:00Z",
  });
  assert.equal(data.conversations[1].last_message, null);
  assert.equal(data.conversations[1].partner_name, null);
});

// ── CH2 ──────────────────────────────────────────────────────────────────────

test("CH2: non-participants and malformed ids get 404", async () => {
  const url = new URL("http://localhost/x");
  const outsider = db((c) =>
    table(c) === "connections" ? connection("accepted", partner, stranger) : []
  );
  assert.equal((await getThread(outsider, connId, url)).status, 404);
  assert.equal((await getThread(outsider, "not-a-uuid", url)).status, 404);
  const missing = db(() => []);
  assert.equal((await getThread(missing, connId, url)).status, 404);
});

test("CH2: thread pages ascend, report has_more, and return the partner's read marker", async () => {
  const calls: Call[] = [];
  const newestFirst = [msg(3), msg(2, me), msg(1)];
  const client = db(
    (c) => {
      if (table(c) === "connections") return connection();
      if (table(c) === "connection_messages") return newestFirst;
      if (table(c) === "connection_reads")
        return [
          { user_id: me, last_read_at: "2026-11-28T12:05:00Z" },
          { user_id: partner, last_read_at: "2026-11-28T12:02:30Z" },
        ];
      if (table(c) === "matching_goals") return names;
    },
    { calls }
  );
  const res = await getThread(
    client,
    connId,
    new URL("http://localhost/x?limit=2&before=2026-11-28T13:00:00Z")
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.has_more, true);
  assert.deepEqual(
    data.messages.map((m: ChatMessage) => m.body),
    ["message 2", "message 3"]
  );
  assert.equal(data.partner_last_read_at, "2026-11-28T12:02:30Z");
  assert.equal(data.connection.partner_name, "Pat Partner");
  assert.equal(data.connection.can_message, true);
  assert.equal(data.me, me);

  const query = calls.find((c) => table(c) === "connection_messages")!.url.searchParams;
  assert.equal(query.get("limit"), "3");
  assert.equal(query.get("connection_id"), `eq.${connId}`);
  assert.equal(query.get("created_at"), "lt.2026-11-28T13:00:00.000Z");
});

test("CH2: closed connections keep their history readable but read-only", async () => {
  const res = await getThread(
    db((c) => (table(c) === "connections" ? connection("cancelled") : [])),
    connId,
    new URL("http://localhost/x")
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).connection.can_message, false);
});

test("CH2: an invalid `before` cursor is a 422", async () => {
  const res = await getThread(
    db(() => []),
    connId,
    new URL("http://localhost/x?before=yesterday")
  );
  assert.equal(res.status, 422);
});

// ── CH3 ──────────────────────────────────────────────────────────────────────

test("CH3: sending validates sign-in, body, connection status and rate limit", async () => {
  const allow = () => true;
  const accepted = db((c) => (table(c) === "connections" ? connection() : null));

  assert.equal(
    (
      await sendMessage(
        db(() => null, { signedIn: false }),
        connId,
        post({ body: "hi" }),
        allow
      )
    ).status,
    401
  );
  assert.equal((await sendMessage(accepted, connId, post("{not json"), allow)).status, 422);
  const empty = await sendMessage(accepted, connId, post({ body: "  \n\n " }), allow);
  assert.equal(empty.status, 422);
  assert.equal((await empty.json()).code, "EMPTY_MESSAGE");
  const long = await sendMessage(accepted, connId, post({ body: "x".repeat(2001) }), allow);
  assert.equal((await long.json()).code, "MESSAGE_TOO_LONG");

  for (const status of ["pending", "rejected", "cancelled", "blocked"]) {
    const res = await sendMessage(
      db((c) => (table(c) === "connections" ? connection(status) : null)),
      connId,
      post({ body: "hi" }),
      allow
    );
    assert.equal(res.status, 409, status);
    assert.equal((await res.json()).code, "CHAT_CLOSED");
  }

  const limited = await sendMessage(accepted, connId, post({ body: "hi" }), () => false);
  assert.equal(limited.status, 429);
});

test("CH3: a valid message is normalized, inserted as the caller, and returned", async () => {
  const calls: Call[] = [];
  const client = db(
    (c) => {
      if (table(c) === "connections") return connection("accepted", partner, me);
      if (table(c) === "connection_messages" && c.method === "POST")
        return { ...msg(9, me), body: (c.body as { body: string }).body };
    },
    { calls }
  );
  const res = await sendMessage(
    client,
    connId,
    post({ body: "  hello\r\n\n\n\nthere  " }),
    () => true
  );
  assert.equal(res.status, 201);
  const insert = calls.find((c) => c.method === "POST")!;
  assert.deepEqual(insert.body, {
    connection_id: connId,
    sender_id: me,
    kind: "text",
    body: "hello\n\nthere",
  });
  assert.equal((await res.json()).message.body, "hello\n\nthere");
});

test("CH3: marking read upserts only the caller's own marker", async () => {
  const calls: Call[] = [];
  const now = new Date("2026-11-28T15:00:00Z");
  const client = db((c) => (table(c) === "connections" ? connection() : null), { calls });
  const res = await markThreadRead(client, connId, now);
  assert.equal(res.status, 200);
  const upsert = calls.find((c) => c.method === "POST")!;
  assert.equal(table(upsert), "connection_reads");
  assert.equal(upsert.url.searchParams.get("on_conflict"), "connection_id,user_id");
  assert.deepEqual(upsert.body, {
    connection_id: connId,
    user_id: me,
    last_read_at: "2026-11-28T15:00:00.000Z",
  });
});

// ── CH4 ──────────────────────────────────────────────────────────────────────

const config = { url: "wss://test.livekit.cloud", apiKey: "APItest", apiSecret: "s".repeat(40) };

test("CH4: LiveKit config is read from server env and requires all three values", () => {
  assert.equal(liveKitConfigFromEnv({}), null);
  assert.equal(liveKitConfigFromEnv({ LIVEKIT_URL: "wss://x", LIVEKIT_API_KEY: "k" }), null);
  assert.deepEqual(
    liveKitConfigFromEnv({
      LIVEKIT_URL: " wss://x ",
      LIVEKIT_API_KEY: "k",
      LIVEKIT_API_SECRET: "s",
    }),
    { url: "wss://x", apiKey: "k", apiSecret: "s" }
  );
});

test("CH4: call tokens are refused for strangers, closed connections, and missing config", async () => {
  const allow = () => true;
  const stranger_ = db((c) =>
    table(c) === "connections" ? connection("accepted", partner, stranger) : null
  );
  assert.equal((await createCallToken(stranger_, connId, post({}), { config, allow })).status, 404);
  const pending = db((c) => (table(c) === "connections" ? connection("pending") : null));
  assert.equal((await createCallToken(pending, connId, post({}), { config, allow })).status, 409);
  const accepted = db((c) => (table(c) === "connections" ? connection() : null));
  const off = await createCallToken(accepted, connId, post({}), { config: null, allow });
  assert.equal(off.status, 503);
  assert.equal((await off.json()).code, "CALL_UNAVAILABLE");
  assert.equal(
    (await createCallToken(accepted, connId, post({}), { config, allow: () => false })).status,
    429
  );
  assert.equal(
    (
      await createCallToken(
        db(() => null, { signedIn: false }),
        connId,
        post({}),
        { config, allow }
      )
    ).status,
    401
  );
});

test("CH4: a signed token joins exactly the connection's room as the caller", async () => {
  const calls: Call[] = [];
  const client = db(
    (c) => {
      if (table(c) === "connections") return connection();
      if (table(c) === "matching_goals") return names;
      if (table(c) === "connection_messages") return null;
    },
    { calls }
  );
  const now = new Date("2026-11-28T12:00:00Z");
  const res = await createCallToken(client, connId, post({ announce: true }), {
    config,
    allow: () => true,
    now,
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.url, config.url);
  assert.equal(data.room, callRoomName(connId));
  assert.equal(data.name, "Me Myself");
  assert.equal(data.expires_at, "2026-11-28T14:00:00.000Z");

  const claims = await new TokenVerifier(config.apiKey, config.apiSecret).verify(data.token);
  assert.equal(claims.sub, me);
  assert.equal(claims.name, "Me Myself");
  assert.equal(claims.video?.room, `pm-connection-${connId}`);
  assert.equal(claims.video?.roomJoin, true);
  assert.equal(claims.video?.canPublish, true);
  assert.equal(claims.video?.roomAdmin, false);
  assert.equal(claims.video?.roomCreate, false);

  // announce posts a "call" message so the partner sees a Join card.
  const announce = calls.find((c) => c.method === "POST" && table(c) === "connection_messages");
  assert.deepEqual(announce?.body, {
    connection_id: connId,
    sender_id: me,
    kind: "call",
    body: "Me Myself started a video meeting.",
  });
});

test("CH4: joining without announce posts nothing to the chat", async () => {
  const calls: Call[] = [];
  const client = db((c) => (table(c) === "connections" ? connection() : []), { calls });
  const res = await createCallToken(
    client,
    connId,
    new Request("http://localhost/api", { method: "POST" }),
    {
      config,
      allow: () => true,
    }
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).name, "me");
  assert.equal(calls.filter((c) => c.method === "POST").length, 0);
});

// ── CH5 ──────────────────────────────────────────────────────────────────────

test("CH5: merging realtime echoes keeps one copy, in order", () => {
  const merged = mergeMessages([msg(1), msg(3)], [msg(2), msg(3), msg(1)]);
  assert.deepEqual(
    merged.map((m) => m.body),
    ["message 1", "message 2", "message 3"]
  );
  assert.equal(normalizeMessage(42), "");
  assert.equal(normalizeMessage(" a\r\nb "), "a\nb");
});
