/**
 * AI session notes
 *
 *   SN1: generator output is validated and clamped; owners map to author/partner.
 *   SN2: AI failures fall back to deterministic template notes.
 *   SN3: transcripts use neutral speaker labels (no names or ids).
 *   SN4: handlers check sign-in, participation, acceptance, input, content and
 *        rate limits; notes are returned with a `mine` flag.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import {
  buildNotes,
  buildTranscript,
  deleteNote,
  generateNotes,
  listNotes,
  normalizeNotes,
  notesPrompt,
  templateNotes,
  type NotesContext,
} from "../lib/ai/session-notes";
import type { ChatMessage } from "../lib/chat/shared";

const me = "11111111-1111-4111-8111-111111111111";
const partner = "22222222-2222-4222-8222-222222222222";
const stranger = "33333333-3333-4333-8333-333333333333";
const connId = "44444444-4444-4444-8444-444444444444";
const noteId = "77777777-7777-4777-8777-777777777777";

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
        data: { user: signedIn ? { id: me } : null },
        error: signedIn ? null : new Error("No session"),
      }),
    },
  });
  return client;
}

const connection = (status = "accepted", a = me, b = partner) => [
  { id: connId, requester_id: a, receiver_id: b, status, session_topic: "Graphs" },
];
const msg = (n: number, sender = partner, kind: "text" | "call" = "text"): ChatMessage => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  connection_id: connId,
  sender_id: sender,
  kind,
  body: kind === "call" ? "" : `message\n ${n}`,
  created_at: new Date(Date.UTC(2026, 10, 28, 12, n)).toISOString(),
});
const noteRow = (author = me) => ({
  id: noteId,
  connection_id: connId,
  author_id: author,
  title: "Graphs review",
  summary: "We covered BFS.",
  topics: ["BFS"],
  action_items: [{ task: "Practice DFS", owner: "author" }],
  next_session: null,
  source: "ai",
  message_count: 4,
  created_at: "2026-11-28T13:00:00Z",
});
const post = (value: unknown) =>
  new Request("http://localhost/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof value === "string" ? value : JSON.stringify(value),
  });
const context: NotesContext = {
  session_topic: "Graphs",
  transcript: "[2026-11-28 12:00] Student A: hi",
  extra_notes: "",
  message_count: 3,
};

// ── SN1 ──────────────────────────────────────────────────────────────────────

test("SN1: notes are cleaned, clamped, de-duplicated and owners mapped", () => {
  const notes = normalizeNotes({
    title: "  Graph   search  ",
    summary: "x".repeat(3000),
    topics: ["BFS", "BFS", "", 5, ...Array.from({ length: 10 }, (_, i) => `t${i}`)],
    action_items: [
      { task: "Do DFS", owner: "A" },
      { task: "Read ch. 4", owner: "B" },
      { task: "Meet again", owner: "both" },
      { task: "Mystery", owner: "Z" },
      { task: "   ", owner: "A" },
      "junk",
    ],
    next_session: "   ",
  });
  assert.ok(notes);
  assert.equal(notes.title, "Graph search");
  assert.equal(notes.summary.length, 2000);
  assert.equal(notes.topics.length, 8);
  assert.equal(notes.topics.filter((t) => t === "BFS").length, 1);
  assert.deepEqual(
    notes.action_items.map((a) => a.owner),
    ["author", "partner", "both", "both"]
  );
  assert.equal(notes.next_session, null);
});

test("SN1: unusable output is rejected", () => {
  for (const raw of [null, "text", [], { title: "only a title" }, { summary: "only a summary" }])
    assert.equal(normalizeNotes(raw), null);
});

// ── SN2 ──────────────────────────────────────────────────────────────────────

test("SN2: generator errors, bad output and a missing key fall back to template notes", async () => {
  const failing = await buildNotes(context, async () => {
    throw new Error("timeout");
  });
  assert.equal(failing.source, "template");
  assert.equal(failing.title, "Graphs — session notes");
  assert.deepEqual(failing.topics, ["Graphs"]);

  assert.equal((await buildNotes(context, async () => ({ nope: true }))).source, "template");
  assert.equal((await buildNotes(context, null)).source, "template");

  const ai = await buildNotes(context, async () => ({ title: "T", summary: "S" }));
  assert.equal(ai.source, "ai");
  assert.deepEqual(ai.action_items, []);
});

test("SN2: template notes include the student's own notes", () => {
  const notes = templateNotes({ ...context, session_topic: null, extra_notes: "We did proofs" });
  assert.equal(notes.title, "Study session — session notes");
  assert.match(notes.summary, /3 chat messages/);
  assert.match(notes.summary, /We did proofs/);
});

// ── SN3 ──────────────────────────────────────────────────────────────────────

test("SN3: transcripts use neutral labels and flatten message bodies", () => {
  const transcript = buildTranscript([msg(1, me), msg(2), msg(3, me, "call")], me);
  assert.equal(
    transcript,
    [
      "[2026-11-28 12:01] Student A: message 1",
      "[2026-11-28 12:02] Student B: message 2",
      "[2026-11-28 12:03] Student A started a video call.",
    ].join("\n")
  );
  assert.doesNotMatch(transcript, new RegExp(`${me}|${partner}`));
  const prompt = notesPrompt({ ...context, extra_notes: "call notes" });
  assert.match(prompt, /Planned session topic: Graphs/);
  assert.match(prompt, /notes about the call:\ncall notes/);
});

// ── SN4 ──────────────────────────────────────────────────────────────────────

test("SN4: listing needs sign-in and participation, and flags the student's own notes", async () => {
  assert.equal(
    (
      await listNotes(
        db(() => null, { signedIn: false }),
        connId
      )
    ).status,
    401
  );
  assert.equal(
    (
      await listNotes(
        db(() => []),
        "bad-id"
      )
    ).status,
    404
  );
  const outsider = db((c) =>
    c.table === "connections" ? connection("accepted", partner, stranger) : []
  );
  assert.equal((await listNotes(outsider, connId)).status, 404);

  const res = await listNotes(
    db((c) =>
      c.table === "connections"
        ? connection("cancelled")
        : [noteRow(me), { ...noteRow(partner), id: "n2" }]
    ),
    connId
  );
  assert.equal(res.status, 200);
  const { notes } = await res.json();
  assert.deepEqual(
    notes.map((n: { mine: boolean }) => n.mine),
    [true, false]
  );
});

test("SN4: generating validates input, acceptance, content and rate limit", async () => {
  const accepted = (messages: ChatMessage[]) =>
    db((c) =>
      c.table === "connections" ? connection() : c.table === "connection_messages" ? messages : []
    );
  const ai = async () => ({ title: "T", summary: "S" });

  assert.equal(
    (
      await generateNotes(
        db(() => null, { signedIn: false }),
        connId,
        post({}),
        ai
      )
    ).status,
    401
  );
  const tooLong = await generateNotes(
    accepted([]),
    connId,
    post({ extra_notes: "x".repeat(2001) }),
    ai
  );
  assert.equal(tooLong.status, 422);
  assert.equal((await tooLong.json()).code, "NOTES_TOO_LONG");
  assert.equal(
    (await generateNotes(accepted([]), connId, post({ extra_notes: 5 }), ai)).status,
    422
  );
  assert.equal((await generateNotes(accepted([]), connId, post("{bad"), ai)).status, 422);

  const pending = db((c) => (c.table === "connections" ? connection("pending") : []));
  const closed = await generateNotes(pending, connId, post({}), ai, () => true);
  assert.equal(closed.status, 409);
  assert.equal((await closed.json()).code, "CHAT_CLOSED");

  const limited = await generateNotes(
    accepted([msg(1), msg(2)]),
    connId,
    post({}),
    ai,
    () => false
  );
  assert.equal(limited.status, 429);

  const thin = await generateNotes(
    accepted([msg(1), msg(2, me, "call")]),
    connId,
    post({}),
    ai,
    () => true
  );
  assert.equal(thin.status, 422);
  assert.equal((await thin.json()).code, "NOT_ENOUGH_CONTENT");
});

test("SN4: generating summarises the newest messages and saves the note as the student", async () => {
  const calls: Call[] = [];
  let seen: NotesContext | null = null;
  const client = db(
    (c) => {
      if (c.table === "connections") return connection("accepted", partner, me);
      if (c.table === "connection_messages") return [msg(3), msg(2, me), msg(1)];
      // .single() reads one object back from the insert.
      if (c.table === "session_notes") return { ...noteRow(me), ...(c.body as object) };
    },
    { calls }
  );
  const res = await generateNotes(
    client,
    connId,
    post({ extra_notes: "  went over BFS  " }),
    async (ctx) => {
      seen = ctx;
      return {
        title: "BFS session",
        summary: "Good.",
        action_items: [{ task: "DFS", owner: "B" }],
      };
    },
    () => true
  );
  assert.equal(res.status, 201);
  const { note } = await res.json();
  assert.equal(note.mine, true);
  assert.equal(note.title, "BFS session");

  assert.equal(seen!.extra_notes, "went over BFS");
  assert.match(seen!.transcript, /^\[2026-11-28 12:01\] Student B: message 1/);
  const query = calls.find((c) => c.table === "connection_messages")!.url.searchParams;
  assert.equal(query.get("limit"), "80");
  const insert = calls.find((c) => c.table === "session_notes" && c.method === "POST")!
    .body as Record<string, unknown>;
  assert.equal(insert.author_id, me);
  assert.equal(insert.source, "ai");
  assert.equal(insert.message_count, 3);
  assert.deepEqual(insert.action_items, [{ task: "DFS", owner: "partner" }]);
});

test("SN4: deleting is limited to the author's own notes", async () => {
  assert.equal(
    (
      await deleteNote(
        db(() => null, { signedIn: false }),
        connId,
        noteId
      )
    ).status,
    401
  );
  assert.equal(
    (
      await deleteNote(
        db(() => null),
        connId,
        "bad"
      )
    ).status,
    404
  );

  const calls: Call[] = [];
  const none = await deleteNote(
    db(() => [], { calls }),
    connId,
    noteId
  );
  assert.equal(none.status, 404);
  const query = calls[0].url.searchParams;
  assert.equal(calls[0].method, "DELETE");
  assert.equal(query.get("author_id"), `eq.${me}`);
  assert.equal(query.get("connection_id"), `eq.${connId}`);

  const ok = await deleteNote(
    db(() => [{ id: noteId }]),
    connId,
    noteId
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { id: noteId, deleted: true });
});
