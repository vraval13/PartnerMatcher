/**
 * AI topic tags.
 *
 * A course-topic goal's free-text topic ("Graph algorithms – BFS/DFS") is turned
 * into a small set of normalized concept tags (["graph-algorithms", "bfs", "dfs",
 * "graph-traversal"]). Matching then accepts an exact topic OR shared tags, so
 * students who describe the same material differently can still find each other.
 *
 * This module holds the pure helpers (safe for client bundles). The Gemini
 * call lives in ./topic-tagger.ts, which is server-only.
 */
export const MAX_TAGS = 8;
export const MAX_TAG_LENGTH = 40;
export const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export type TagSource = "ai" | "keyword";
export type TopicTagResult = { tags: string[]; source: TagSource };

/** Words that carry no topical meaning. Kept in sync with the backfill in
 *  supabase/migrations/20261126000000_ai_topic_tags.sql. */
const STOPWORDS = new Set(
  (
    "a an and the of for to in on with by at from or vs intro introduction basics basic " +
    "topic topics chapter week unit lecture lectures part review study studying course class " +
    "hw homework notes about into using how what is are be"
  ).split(" ")
);

function lowerWithLanguageNames(value: string) {
  return value.toLowerCase().replace(/c\+\+/g, "cpp").replace(/c#/g, "csharp");
}

/** Normalize a single tag to lowercase kebab-case, or null if nothing usable remains. */
export function sanitizeTag(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const slug = lowerWithLanguageNames(raw.normalize("NFKD"))
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_TAG_LENGTH)
    .replace(/-+$/g, "");
  return TAG_PATTERN.test(slug) ? slug : null;
}

/** Sanitize, de-duplicate, and cap a list of tags. Non-arrays yield []. */
export function sanitizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const value of raw) {
    const tag = sanitizeTag(value);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length === MAX_TAGS) break;
  }
  return out;
}

/** Deterministic fallback: meaningful words of the topic, in order. */
export function keywordTags(topic: string | null | undefined): string[] {
  const words = lowerWithLanguageNames(topic ?? "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  return sanitizeTags(words);
}

/** Dice coefficient over two tag sets, plus the tags they share. */
export function topicSimilarity(a: readonly string[] = [], b: readonly string[] = []) {
  const left = new Set(a);
  const right = new Set(b);
  const shared = [...left].filter((tag) => right.has(tag));
  const score = left.size + right.size === 0 ? 0 : (2 * shared.length) / (left.size + right.size);
  return { score, shared };
}

/** Quote a value for use inside a PostgREST or()/and() filter string. */
export function postgrestQuote(value: string) {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Best-effort per-user limiter for the tag preview endpoint (per server
 * instance). Protects the API budget from a stuck "Suggest" button or a script.
 */
export function createRateLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string, now = Date.now()) => {
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 5_000) {
      for (const [k, times] of hits) if (times.every((t) => now - t >= windowMs)) hits.delete(k);
    }
    return true;
  };
}
