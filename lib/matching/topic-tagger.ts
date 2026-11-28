/**
 * Server-only Claude tagger for AI topic tags (see ./topic-tags.ts).
 *
 * Tags come from Claude when ANTHROPIC_API_KEY is configured on the server.
 * Every failure path (no key, timeout, refusal, malformed output, API error)
 * falls back to deterministic keyword tags, so saving a goal never depends on
 * the AI being available. Only the topic and course code are sent to Claude —
 * never a name, email, institution, or any other personal detail.
 */
import Anthropic from "@anthropic-ai/sdk";
import { keywordTags, sanitizeTags, type TopicTagResult } from "./topic-tags";

/** Anything that can propose raw tags for a topic. Injected in tests. */
export type TopicTagger = (topic: string, courseCode: string | null) => Promise<unknown>;

/**
 * Generate tags for a topic. Never throws: any tagger failure, or output that
 * sanitizes to nothing, falls back to keyword tags.
 */
export async function generateTopicTags(
  topic: string,
  courseCode: string | null,
  tagger: TopicTagger | null = defaultTagger()
): Promise<TopicTagResult> {
  const fallback: TopicTagResult = { tags: keywordTags(topic), source: "keyword" };
  if (!tagger || !topic.trim()) return fallback;
  try {
    const tags = sanitizeTags(await tagger(topic, courseCode));
    return tags.length ? { tags, source: "ai" } : fallback;
  } catch {
    return fallback;
  }
}

const SYSTEM_PROMPT = `You label university study topics with concept tags so students studying the same material can be matched, even when they phrase the topic differently.

Return 3 to 6 tags for the topic. Each tag is lowercase kebab-case ASCII (for example "dynamic-programming", "cpp", "bfs"). Include the broad subject area, the specific concepts named, and well-known synonyms or the canonical name a classmate would use for the same material. Expand abbreviations only when the expansion is the more common term. Do not include the course code, the institution, generic words such as "homework", "exam" or "review", or anything about the student.

If the text is not a study topic, return an empty list.`;

const TAG_SCHEMA = {
  type: "object",
  properties: { tags: { type: "array", items: { type: "string" } } },
  required: ["tags"],
  additionalProperties: false,
} as const;

/**
 * Claude-backed tagger, or null when no API key is configured.
 * Uses a short timeout so a slow call degrades to keyword tags instead of
 * holding up the save.
 */
export function createClaudeTagger(
  apiKey: string | undefined = process.env.ANTHROPIC_API_KEY
): TopicTagger | null {
  if (!apiKey) return null;
  const client = new Anthropic({ apiKey, timeout: 8_000, maxRetries: 1 });
  return async (topic, courseCode) => {
    const response = await client.beta.messages.create({
      model: "claude-opus-5-5",
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      max_tokens: 512,
      system: SYSTEM_PROMPT,
      output_config: { effort: "low", format: { type: "json_schema", schema: TAG_SCHEMA } },
      messages: [
        {
          role: "user",
          content: `Course code: ${courseCode?.trim() || "(none)"}\nTopic: ${topic.trim()}`,
        },
      ],
    });
    if (response.stop_reason === "refusal") throw new Error("Topic tagging was refused.");
    const block = response.content.find((b) => b.type === "text");
    if (!block || block.type !== "text") throw new Error("No tag output.");
    const parsed: unknown = JSON.parse(block.text);
    if (!parsed || typeof parsed !== "object") throw new Error("Malformed tag output.");
    return (parsed as { tags?: unknown }).tags;
  };
}

let cachedTagger: TopicTagger | null | undefined;
function defaultTagger() {
  if (cachedTagger === undefined) cachedTagger = createClaudeTagger();
  return cachedTagger;
}
