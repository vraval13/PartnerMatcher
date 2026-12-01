/**
 * POST /api/v1/agent — run the Study Buddy agent for the signed-in student.
 *
 * Body: { message: string, history?: {role, text}[], timezone?: string }
 * Response: a stream of newline-delimited JSON AgentEvents
 * (application/x-ndjson), ending with a "final" or "error" event.
 *
 * The server keeps no conversation state: the client sends the recent turns
 * (text only) with each message. Tools run with the student's own Supabase
 * client, so RLS and every handler's checks still apply.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createRateLimiter } from "../matching/topic-tags";
import { AGENT_TOOLS, type AgentTool } from "./tools";
import { runAgent, type AgentEvent, type ChatTurn, type CreateSession } from "./loop";
import { AiBusyError, createGeminiSessionFactory, isTransientAiError } from "./gemini-session";

export const MAX_AGENT_MESSAGE = 1000;
export const MAX_HISTORY_TURNS = 12;
const MAX_HISTORY_TEXT = 4000;

const reply = (value: unknown, status: number) =>
  Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });

function validTimezone(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

/** Keep only well-formed recent turns, oldest first, clamped in size. */
export function sanitizeHistory(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  const turns = raw
    .filter(
      (t): t is ChatTurn =>
        !!t &&
        typeof t === "object" &&
        (t.role === "user" || t.role === "assistant") &&
        typeof t.text === "string" &&
        t.text.trim().length > 0
    )
    .map((t) => ({ role: t.role, text: t.text.trim().slice(0, MAX_HISTORY_TEXT) }))
    .slice(-MAX_HISTORY_TURNS);
  // Gemini expects the conversation to start with a user turn.
  while (turns.length && turns[0].role !== "user") turns.shift();
  return turns;
}

let cachedFactory: CreateSession | null | undefined;
function defaultFactory() {
  if (cachedFactory === undefined) cachedFactory = createGeminiSessionFactory();
  return cachedFactory;
}

const agentLimiter = createRateLimiter(6, 60_000);

export async function handleAgentRequest(
  db: SupabaseClient,
  request: Request,
  options: {
    createSession?: CreateSession | null;
    tools?: AgentTool[];
    allow?: (key: string) => boolean;
    now?: Date;
  } = {}
): Promise<Response> {
  const { data: auth, error: authError } = await db.auth.getUser();
  const userId = !authError && auth.user ? auth.user.id : null;
  if (!userId) return reply({ error: "Sign in to use Study Buddy." }, 401);

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    body = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
  }
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message || message.length > MAX_AGENT_MESSAGE)
    return reply(
      {
        error: `Write a message of up to ${MAX_AGENT_MESSAGE} characters.`,
        code: "INVALID_MESSAGE",
      },
      422
    );

  const createSession =
    options.createSession === undefined ? defaultFactory() : options.createSession;
  if (!createSession)
    return reply(
      {
        error: "Study Buddy needs an AI key. Ask your administrator to set GEMINI_API_KEY.",
        code: "AI_UNAVAILABLE",
      },
      503
    );
  if (!(options.allow ?? agentLimiter)(userId))
    return reply(
      {
        error: "Study Buddy is busy with your earlier requests. Wait a minute.",
        code: "RATE_LIMITED",
      },
      429
    );

  const ctx = {
    db,
    now: options.now ?? new Date(),
    timezone: validTimezone(body.timezone) ?? "America/New_York",
  };
  const history = sanitizeHistory(body.history);
  const encoder = new TextEncoder();
  const abort = new AbortController();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: AgentEvent) => {
        if (!abort.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      try {
        await runAgent({
          createSession,
          tools: options.tools ?? AGENT_TOOLS,
          ctx,
          history,
          message,
          emit,
          signal: abort.signal,
        });
      } catch (error) {
        const busy = error instanceof AiBusyError || isTransientAiError(error);
        if (!busy)
          console.error("[agent] run failed:", error instanceof Error ? error.message : error);
        emit({
          type: "error",
          message: busy
            ? "Gemini is overloaded right now (high demand on Google's side). Please try again in a minute."
            : "Study Buddy ran into a problem talking to the AI. Please try again.",
        });
      } finally {
        if (!abort.signal.aborted) controller.close();
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
