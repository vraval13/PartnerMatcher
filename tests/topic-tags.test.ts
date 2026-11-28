/**
 * AI topic tags
 *
 * AC1: a course-topic goal is saved with normalized concept tags — from Claude
 *      when available, otherwise deterministic keyword tags. Saving never fails
 *      because the AI is unavailable, slow, refuses, or returns junk.
 * AC2: students in the same course whose topics are worded differently but
 *      share a tag are matched as a "related topic"; an exact topic still
 *      ranks higher, and unrelated topics are still excluded.
 * AC3: a student can preview and edit tags before saving; client-sent tags are
 *      re-sanitized on the server, never trusted as-is.
 * AC4: connection requests to a related-topic match are allowed (same
 *      eligibility rule as search).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import {
  createRateLimiter,
  keywordTags,
  postgrestQuote,
  sanitizeTag,
  sanitizeTags,
  topicSimilarity,
} from "../lib/matching/topic-tags";
import { createClaudeTagger, generateTopicTags } from "../lib/matching/topic-tagger";
import { rankCandidates, topicMatch, type Goal } from "../lib/matching/engine";
import { findMatches, saveGoal, suggestTopicTags } from "../lib/matching/http";
import { isEligibleCandidate } from "../lib/connections/http";

const userId = "11111111-1111-4111-8111-111111111111";
const goalId = "22222222-2222-4222-8222-222222222222";
const now = new Date("2026-11-02T12:00:00Z");

// ── helpers ──────────────────────────────────────────────────────────────────

function db(lookup: (url: URL, init?: RequestInit) => unknown, signedIn = true) {
  const client = createClient("https://example.supabase.co", "public-test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) =>
        new Response(JSON.stringify(lookup(new URL(String(input)), init) ?? null), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    },
  });
  Object.defineProperty(client, "auth", {
    value: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({
        data: { user: signedIn ? { id: userId } : null },
        error: signedIn ? null : new Error("No session"),
      }),
    },
  });
  return client;
}
const post = (value: unknown) =>
  new Request("http://localhost/api", { method: "POST", body: JSON.stringify(value) });

function goal(p: Partial<Goal> = {}): Goal {
  return {
    id: "q",
    user_id: "query",
    mode: "course",
    display_name: "Student",
    institution: "NYU",
    course_code: "CS-GY 6033",
    topic: "BFS and DFS",
    topic_tags: ["graph-traversal", "bfs", "dfs"],
    assignment_id: null,
    due_date: null,
    timezone: "America/New_York",
    location_preference: "online",
    location: "",
    is_listed: true,
    archived_at: null,
    availability: [
      { weekday: 0, start_time: "14:00", end_time: "16:00", timezone: "America/New_York" },
    ],
    ...p,
  };
}

const coursePayload = {
  category: "course",
  subject_or_skill: "Algorithms",
  proficiency_level: "intermediate",
  mode: "course",
  display_name: "Kai",
  institution: "NYU",
  course_code: "CS-GY 6033",
  topic: "Graph algorithms – BFS/DFS",
  assignment_id: null,
  due_date: null,
  timezone: "UTC",
  location_preference: "online",
  location: "",
  is_listed: true,
  availability: [{ weekday: 0, start_time: "14:00", end_time: "16:00", timezone: "UTC" }],
};

// ── pure helpers ─────────────────────────────────────────────────────────────

test("sanitizeTag: kebab-case ASCII, language names preserved, junk rejected", () => {
  assert.equal(sanitizeTag("  Dynamic Programming "), "dynamic-programming");
  assert.equal(sanitizeTag("C++"), "cpp");
  assert.equal(sanitizeTag("C#"), "csharp");
  assert.equal(sanitizeTag("Node.js"), "node-js");
  assert.equal(sanitizeTag("Café"), "cafe");
  assert.equal(sanitizeTag("!!!"), null);
  assert.equal(sanitizeTag(42), null);
  assert.equal(sanitizeTag("x".repeat(80))?.length, 40);
});

test("sanitizeTags: de-duplicates, caps at 8, ignores non-arrays", () => {
  assert.deepEqual(sanitizeTags(["BFS", "bfs", " Bfs "]), ["bfs"]);
  assert.equal(sanitizeTags(Array.from({ length: 20 }, (_, i) => `t${i}`)).length, 8);
  assert.deepEqual(sanitizeTags("bfs"), []);
  assert.deepEqual(sanitizeTags(null), []);
});

test("keywordTags: drops stopwords and filler, keeps meaningful words in order", () => {
  assert.deepEqual(keywordTags("Intro to Graph Algorithms: BFS & DFS"), [
    "graph",
    "algorithms",
    "bfs",
    "dfs",
  ]);
  assert.deepEqual(keywordTags("Week 3 review of C++ templates"), ["cpp", "templates"]);
  assert.deepEqual(keywordTags(""), []);
});

test("topicSimilarity: Dice coefficient with the shared tags listed", () => {
  assert.deepEqual(topicSimilarity(["a", "b"], ["b", "c"]), { score: 0.5, shared: ["b"] });
  assert.deepEqual(topicSimilarity([], []), { score: 0, shared: [] });
  assert.equal(topicSimilarity(["a"], ["a"]).score, 1);
});

test("postgrestQuote escapes quotes and backslashes for or() filters", () => {
  assert.equal(postgrestQuote('a,b"c\\d'), '"a,b\\"c\\\\d"');
});

test("rate limiter allows N calls per window per key", () => {
  const allow = createRateLimiter(2, 1000);
  assert.equal(allow("u", 0), true);
  assert.equal(allow("u", 10), true);
  assert.equal(allow("u", 20), false);
  assert.equal(allow("other", 20), true, "limits are per user");
  assert.equal(allow("u", 1500), true, "window slides");
});

// ── AC1: generation with fallback ────────────────────────────────────────────

test("AC1: Claude tags are sanitized and labelled as AI", async () => {
  const result = await generateTopicTags("Graph algorithms", "CS1", async () => [
    "Graph Traversal",
    "BFS",
  ]);
  assert.deepEqual(result, { tags: ["graph-traversal", "bfs"], source: "ai" });
});

test("AC1: tagger receives only the topic and course code", async () => {
  const seen: unknown[][] = [];
  await generateTopicTags("Graph algorithms", "CS1", async (...args) => {
    seen.push(args);
    return ["graphs"];
  });
  assert.deepEqual(seen, [["Graph algorithms", "CS1"]]);
});

test("AC1: tagger error, malformed output, or empty output falls back to keywords", async () => {
  const keyword = { tags: ["graph", "algorithms"], source: "keyword" };
  assert.deepEqual(
    await generateTopicTags("Graph algorithms", null, async () => {
      throw new Error("timeout");
    }),
    keyword
  );
  assert.deepEqual(
    await generateTopicTags("Graph algorithms", null, async () => "not-an-array"),
    keyword
  );
  assert.deepEqual(await generateTopicTags("Graph algorithms", null, async () => ["!!"]), keyword);
  assert.deepEqual(await generateTopicTags("Graph algorithms", null, null), keyword);
});

test("AC1: no ANTHROPIC_API_KEY means no Claude tagger (keyword fallback only)", () => {
  assert.equal(createClaudeTagger(""), null);
  assert.equal(createClaudeTagger(undefined), null);
});

test("AC1: saving a course goal generates tags and sends them in the RPC payload", async () => {
  let payload: Record<string, unknown> | null = null;
  const client = db((url, init) => {
    assert.equal(url.pathname, "/rest/v1/rpc/create_matching_goal");
    payload = JSON.parse(String(init?.body)).payload;
    return goalId;
  });
  const res = await saveGoal(client, post(coursePayload), now, async () => [
    "Graph Traversal",
    "BFS",
    "DFS",
  ]);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.deepEqual(body, {
    id: goalId,
    topic_tags: ["graph-traversal", "bfs", "dfs"],
    tag_source: "ai",
  });
  assert.deepEqual(payload!.topic_tags, ["graph-traversal", "bfs", "dfs"]);
});

test("AC1: saving still succeeds with keyword tags when Claude fails", async () => {
  const client = db(() => goalId);
  const res = await saveGoal(client, post(coursePayload), now, async () => {
    throw new Error("API down");
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.tag_source, "keyword");
  assert.deepEqual(body.topic_tags, ["graph", "algorithms", "bfs", "dfs"]);
});

test("AC1: assignment, exam, and skill goals store no tags and never call the tagger", async () => {
  let payload: Record<string, unknown> | null = null;
  const client = db((_url, init) => {
    payload = JSON.parse(String(init?.body)).payload;
    return goalId;
  });
  const res = await saveGoal(
    client,
    post({ ...coursePayload, mode: "assignment", assignment_id: "HW1", due_date: "2099-01-01" }),
    now,
    async () => {
      throw new Error("Must not be called");
    }
  );
  assert.equal(res.status, 201);
  assert.deepEqual(payload!.topic_tags, []);
  assert.equal((await res.json()).tag_source, null);
});

// ── AC3: reviewed tags ───────────────────────────────────────────────────────

test("AC3: tags reviewed in the form are re-sanitized server-side and used as-is", async () => {
  let payload: Record<string, unknown> | null = null;
  const client = db((_url, init) => {
    payload = JSON.parse(String(init?.body)).payload;
    return goalId;
  });
  const res = await saveGoal(
    client,
    post({
      ...coursePayload,
      topic_tags: ["Graph Traversal", "<script>", "bfs", "bfs", 7],
    }),
    now,
    async () => {
      throw new Error("Reviewed tags must not be regenerated");
    }
  );
  assert.equal(res.status, 201);
  assert.deepEqual(payload!.topic_tags, ["graph-traversal", "script", "bfs"]);
  assert.equal((await res.json()).tag_source, "reviewed");
});

test("AC3: preview endpoint requires sign-in", async () => {
  const res = await suggestTopicTags(
    db(() => null, false),
    post({ topic: "Graphs" }),
    null
  );
  assert.equal(res.status, 401);
});

test("AC3: preview endpoint validates the topic and course code", async () => {
  const client = db(() => null);
  for (const body of [
    {},
    { topic: "  " },
    { topic: "x".repeat(201) },
    { topic: "ok", course_code: "c".repeat(41) },
  ]) {
    const res = await suggestTopicTags(client, post(body), null, () => true);
    assert.equal(res.status, 422);
    assert.equal((await res.json()).code, "INVALID_TOPIC");
  }
});

test("AC3: preview endpoint returns tags and source, uncached", async () => {
  const res = await suggestTopicTags(
    db(() => null),
    post({ topic: "Graph algorithms", course_code: "CS1" }),
    async () => ["graphs", "bfs"],
    () => true
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await res.json(), { tags: ["graphs", "bfs"], source: "ai" });
});

test("AC3: preview endpoint is rate limited per user", async () => {
  const res = await suggestTopicTags(
    db(() => null),
    post({ topic: "Graph algorithms" }),
    async () => {
      throw new Error("Must not be called when limited");
    },
    () => false
  );
  assert.equal(res.status, 429);
  assert.equal((await res.json()).code, "RATE_LIMITED");
});

// ── AC2: matching ────────────────────────────────────────────────────────────

test("AC2: exact topic scores 100 and is labelled exact", () => {
  const match = topicMatch(goal(), goal({ topic: " bfs  AND dfs", topic_tags: [] }));
  assert.deepEqual(match, { kind: "exact", score: 100, shared_tags: [] });
});

test("AC2: shared tags make a related topic scored 40–95 by overlap", () => {
  const match = topicMatch(
    goal(),
    goal({ topic: "Graph traversal", topic_tags: ["graph-traversal", "shortest-paths"] })
  );
  assert.equal(match?.kind, "related");
  assert.deepEqual(match?.shared_tags, ["graph-traversal"]);
  // Dice = 2*1/(3+2) = 0.4 → 40 + 55*0.4 = 62
  assert.equal(match?.score, 62);
});

test("AC2: no shared tags and different topic is not a match", () => {
  assert.equal(
    topicMatch(goal(), goal({ topic: "Dynamic programming", topic_tags: ["dp"] })),
    null
  );
  assert.equal(
    topicMatch(goal({ topic_tags: [] }), goal({ topic: "Other", topic_tags: [] })),
    null
  );
});

test("AC2: ranking includes related matches below exact ones, excludes unrelated", () => {
  const results = rankCandidates(
    goal(),
    [
      goal({
        id: "related",
        user_id: "u1",
        topic: "Graph traversal",
        topic_tags: ["graph-traversal"],
      }),
      goal({ id: "exact", user_id: "u2", topic: "BFS and DFS", topic_tags: [] }),
      goal({ id: "unrelated", user_id: "u3", topic: "Dynamic programming", topic_tags: ["dp"] }),
    ],
    now
  );
  assert.deepEqual(
    results.map((r) => [r.candidate_goal_id, r.topic_match, r.components.topic]),
    [
      ["exact", "exact", 100],
      ["related", "related", 40 + Math.round(55 * 0.5)],
    ]
  );
  assert.deepEqual(results[1].shared_tags, ["graph-traversal"]);
  assert.ok(results[0].final_score > results[1].final_score);
});

test("AC2: tags never cross courses or institutions", () => {
  const results = rankCandidates(
    goal(),
    [
      goal({
        id: "c1",
        user_id: "u1",
        course_code: "CS-GY 6083",
        topic: "Graphs",
        topic_tags: ["bfs"],
      }),
      goal({
        id: "c2",
        user_id: "u2",
        institution: "Columbia",
        topic: "Graphs",
        topic_tags: ["bfs"],
      }),
    ],
    now
  );
  assert.equal(results.length, 0);
});

test("AC2: search queries exact topic OR tag overlap when the goal has tags", async () => {
  const own = {
    id: goalId,
    user_id: userId,
    information_version: 2,
    category: "course",
    subject_or_skill: "Algorithms",
    proficiency_level: "intermediate",
    mode: "course",
    display_name: "Kai",
    institution: "NYU",
    course_code: "CS-GY 6033",
    topic: "BFS, DFS (graphs)",
    topic_tags: ["graph-traversal", "bfs"],
    assignment_id: null,
    due_date: null,
    timezone: "UTC",
    location_preference: "online",
    location: "",
    is_listed: true,
    archived_at: null,
    matching_availability: [
      { weekday: 0, start_time: "14:00:00", end_time: "16:00:00", timezone: "UTC" },
    ],
  };
  let filter: string | null = null;
  const client = db((url) => {
    if (url.searchParams.get("id") === `eq.${goalId}`) return own;
    filter = url.searchParams.get("or");
    assert.equal(url.searchParams.get("topic_key"), null);
    return [];
  });
  const res = await findMatches(client, post({ goal_id: goalId }), now);
  assert.equal(res.status, 200);
  assert.equal(filter, '(topic_key.eq."bfs, dfs (graphs)",topic_tags.ov.{graph-traversal,bfs})');
});

// ── AC4: connection eligibility ──────────────────────────────────────────────

test("AC4: connection eligibility accepts a related topic with a shared tag", () => {
  const base = {
    id: "own",
    user_id: "a",
    information_version: 2,
    category: "course",
    subject_or_skill_key: "algorithms",
    exam_date: null,
    mode: "course",
    institution_key: "nyu",
    course_key: "cs-gy 6033",
    topic_key: "bfs and dfs",
    topic_tags: ["graph-traversal", "bfs"],
    assignment_id: null,
    is_listed: true,
    archived_at: null,
  };
  const related = {
    ...base,
    id: "c",
    user_id: "b",
    topic_key: "graph traversal",
    topic_tags: ["graph-traversal"],
  };
  const unrelated = { ...base, id: "d", user_id: "b", topic_key: "dp", topic_tags: ["dp"] };
  assert.equal(isEligibleCandidate(base, related), true);
  assert.equal(isEligibleCandidate(base, unrelated), false);
  assert.equal(isEligibleCandidate(base, { ...related, course_key: "other" }), false);
  assert.equal(isEligibleCandidate({ ...base, topic_tags: null }, related), false);
});
