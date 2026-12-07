/**
 * Server-only helper for Gemini structured-output calls.
 *
 * Every AI feature in PartnerMatcher (topic tags, request drafts, goal
 * parsing) uses this one call shape: a short system instruction, one user
 * turn, and a JSON schema the reply must follow. Callers always treat the
 * result as untrusted input and re-validate it before use.
 *
 * GEMINI_API_KEY is read on the server only — never expose it through a
 * NEXT_PUBLIC_ variable. GEMINI_MODEL optionally overrides the model.
 */
import { FinishReason, GoogleGenAI, ThinkingLevel } from "@google/genai";

export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.0-flash";

export type StructuredCall = (request: {
  system: string;
  user: string;
  schema: Record<string, unknown>;
  maxTokens?: number;
}) => Promise<unknown>;

/** A Gemini-backed structured caller, or null when no API key is configured. */
export function createStructuredCall(
  apiKey: string | undefined = process.env.GEMINI_API_KEY,
  timeoutMs = 8_000
): StructuredCall | null {
  if (!apiKey) return null;
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: timeoutMs, retryOptions: { attempts: 2 } },
  });
  return async ({ system, user, schema, maxTokens = 1024 }) => {
    const response = await client.models.generateContent({
      model: GEMINI_MODEL,
      contents: user,
      config: {
        systemInstruction: system,
        maxOutputTokens: maxTokens,
        responseMimeType: "application/json",
        responseJsonSchema: schema,
        // Extraction and short drafting: keep latency low.
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });
    if (response.promptFeedback?.blockReason) throw new Error("The request was blocked.");
    const finish = response.candidates?.[0]?.finishReason;
    if (finish === FinishReason.MAX_TOKENS) throw new Error("The reply was cut off.");
    if (finish && finish !== FinishReason.STOP) throw new Error(`Generation stopped: ${finish}.`);
    const text = response.text;
    if (!text) throw new Error("No structured output.");
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("Malformed structured output.");
    return parsed;
  };
}

/** Nullable variant of a JSON schema (expressed with anyOf, not type arrays). */
export function nullable(schema: Record<string, unknown>) {
  return { anyOf: [schema, { type: "null" }] };
}
