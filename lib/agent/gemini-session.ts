/**
 * Gemini function-calling session for the Study Buddy agent (server only).
 *
 * The model's own turns are appended to the history verbatim, so thought
 * signatures that Gemini attaches to function calls are sent back unchanged
 * (required for multi-step tool use with thinking models).
 */
import { FinishReason, GoogleGenAI, ThinkingLevel, type Content, type Part } from "@google/genai";
import { GEMINI_MODEL } from "../ai/gemini";
import type { CreateSession, ToolCall } from "./loop";

/** Used when the primary model is overloaded. Override with GEMINI_FALLBACK_MODEL. */
export const GEMINI_FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite";

/** Thrown when every model is overloaded or rate limited, so the UI can say so. */
export class AiBusyError extends Error {
  constructor() {
    super("Gemini is busy right now.");
    this.name = "AiBusyError";
  }
}

const TRANSIENT =
  /"code":\s*(429|500|503|504)|RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|high demand|overloaded/i;
export const isTransientAiError = (e: unknown) =>
  TRANSIENT.test(e instanceof Error ? e.message : String(e));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createGeminiSessionFactory(
  apiKey: string | undefined = process.env.GEMINI_API_KEY,
  timeoutMs = 25_000,
  models: string[] = [GEMINI_MODEL, GEMINI_FALLBACK_MODEL]
): CreateSession | null {
  if (!apiKey) return null;
  const client = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: timeoutMs, retryOptions: { attempts: 1 } },
  });
  const candidates = [...new Set(models.filter(Boolean))];
  // A model that just failed with overload is skipped for a while, so the next
  // requests go straight to the fallback instead of waiting on it again.
  const coolingUntil = new Map<string, number>();
  const COOLDOWN_MS = 120_000;

  return ({ system, history, tools }) => {
    const contents: Content[] = history.map((turn) => ({
      role: turn.role === "user" ? "user" : "model",
      parts: [{ text: turn.text }],
    }));
    let callCounter = 0;
    // Once a model has answered, stay on it: its thought signatures are only
    // valid for that model, so switching mid-run would break tool calling.
    let pinned: string | null = null;

    async function generate(config: Parameters<typeof client.models.generateContent>[0]["config"]) {
      const now = Date.now();
      const ready = candidates.filter((m) => (coolingUntil.get(m) ?? 0) <= now);
      const order = pinned ? [pinned] : ready.length ? ready : candidates;
      for (const model of order) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const response = await client.models.generateContent({ model, contents, config });
            pinned = model;
            coolingUntil.delete(model);
            return response;
          } catch (e) {
            if (!isTransientAiError(e)) throw e;
            // A timeout already cost the full budget; move on instead of retrying.
            if (attempt === 0 && !/DEADLINE|timed? ?out|aborted/i.test(String(e))) await sleep(700);
            else break;
          }
        }
        coolingUntil.set(model, Date.now() + COOLDOWN_MS);
      }
      throw new AiBusyError();
    }

    return {
      async send(input) {
        if ("text" in input) {
          contents.push({ role: "user", parts: [{ text: input.text }] });
        } else {
          contents.push({
            role: "user",
            parts: input.results.map((r): Part => ({
              functionResponse: {
                // Echo Gemini's id when it supplied one; local ids are ours.
                ...(r.id.startsWith("local_") ? {} : { id: r.id }),
                name: r.name,
                response: r.response,
              },
            })),
          });
        }

        const response = await generate({
          systemInstruction: system,
          maxOutputTokens: 4096,
          tools: [
            {
              functionDeclarations: tools.map((t) => ({
                name: t.name,
                description: t.description,
                parametersJsonSchema: t.parameters,
              })),
            },
          ],
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        });

        if (response.promptFeedback?.blockReason) throw new Error("The request was blocked.");
        const candidate = response.candidates?.[0];
        const finish = candidate?.finishReason;
        if (finish && finish !== FinishReason.STOP && finish !== FinishReason.MAX_TOKENS)
          throw new Error(`Generation stopped: ${finish}.`);
        const content = candidate?.content;
        if (!content?.parts?.length) return { text: "", calls: [] };
        contents.push({ ...content, role: "model" });

        const parts = content.parts;
        const text = parts
          .filter((p) => typeof p.text === "string" && !p.thought)
          .map((p) => p.text)
          .join("");
        const calls: ToolCall[] = parts
          .filter((p) => p.functionCall?.name)
          .map((p) => ({
            id: p.functionCall!.id || `local_${++callCounter}`,
            name: p.functionCall!.name!,
            args: (p.functionCall!.args ?? {}) as Record<string, unknown>,
          }));
        return { text, calls };
      },
    };
  };
}
