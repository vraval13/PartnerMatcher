/**
 * Live meetings — LiveKit room tokens for the two students of an accepted
 * connection.
 *
 *   POST /api/v1/connections/[id]/call   body: { announce?: boolean }
 *
 * The browser never sees the LiveKit API secret: this handler checks that the
 * caller is a participant of an accepted connection, then signs a short-lived
 * token that can join exactly one room (pm-connection-<id>). With
 * `announce: true` it also posts a "call" message to the chat so the partner
 * gets a Join button in real time.
 *
 * Env (server-only — never NEXT_PUBLIC_):
 *   LIVEKIT_URL         wss://<project>.livekit.cloud
 *   LIVEKIT_API_KEY
 *   LIVEKIT_API_SECRET
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { AccessToken } from "livekit-server-sdk";
import { createRateLimiter } from "../matching/topic-tags";
import { connectionIsOpen } from "../safety/blocks";
import { authUser, displayNames, loadConnection, reply } from "./http";
import { callRoomName, type CallJoinInfo } from "./shared";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CALL_TOKEN_TTL_SECONDS = 2 * 60 * 60;

export type LiveKitConfig = { url: string; apiKey: string; apiSecret: string };

export function liveKitConfigFromEnv(
  env: Record<string, string | undefined> = process.env
): LiveKitConfig | null {
  const url = env.LIVEKIT_URL?.trim();
  const apiKey = env.LIVEKIT_API_KEY?.trim();
  const apiSecret = env.LIVEKIT_API_SECRET?.trim();
  if (!url || !apiKey || !apiSecret) return null;
  return { url, apiKey, apiSecret };
}

/** Sign a token that can join (and publish to) one room only. */
export async function signCallToken(
  config: LiveKitConfig,
  { room, identity, name }: { room: string; identity: string; name: string }
) {
  const token = new AccessToken(config.apiKey, config.apiSecret, {
    identity,
    name,
    ttl: CALL_TOKEN_TTL_SECONDS,
  });
  token.addGrant({
    room,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    // Students can't create other rooms, list rooms, or moderate.
    roomCreate: false,
    roomList: false,
    roomAdmin: false,
  });
  return token.toJwt();
}

const callLimiter = createRateLimiter(10, 60_000);

export async function createCallToken(
  db: SupabaseClient,
  connectionId: string,
  request: Request,
  {
    config = liveKitConfigFromEnv(),
    allow = callLimiter,
    now = new Date(),
  }: {
    config?: LiveKitConfig | null;
    allow?: (key: string) => boolean;
    now?: Date;
  } = {}
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to join a meeting." }, 401);
    if (!UUID.test(connectionId))
      return reply({ error: "Conversation not found.", code: "CONVERSATION_NOT_FOUND" }, 404);

    let announce = false;
    const text = await request.text();
    if (text.trim()) {
      try {
        const body = JSON.parse(text) as unknown;
        announce =
          !!body && typeof body === "object" && (body as { announce?: unknown }).announce === true;
      } catch {
        return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
      }
    }

    const row = await loadConnection(db, connectionId, user.id);
    if (!row)
      return reply({ error: "Conversation not found.", code: "CONVERSATION_NOT_FOUND" }, 404);
    if (row.status !== "accepted")
      return reply(
        { error: "You can meet only partners whose request was accepted.", code: "CHAT_CLOSED" },
        409
      );
    if (!(await connectionIsOpen(db, connectionId)))
      return reply(
        { error: "This meeting isn't available.", code: "INTERACTION_UNAVAILABLE" },
        403
      );
    if (!config)
      return reply(
        {
          error: "Video meetings aren't configured on this server yet.",
          code: "CALL_UNAVAILABLE",
        },
        503
      );
    if (!allow(user.id))
      return reply(
        { error: "Too many join attempts. Wait a moment and try again.", code: "RATE_LIMITED" },
        429
      );

    const names = await displayNames(db, [user.id]);
    const name = names[user.id] || user.email?.split("@")[0] || "Study partner";
    const room = callRoomName(connectionId);
    const token = await signCallToken(config, { room, identity: user.id, name });

    if (announce) {
      // Best effort: a failed announcement must not block joining the call.
      await db
        .from("connection_messages")
        .insert({
          connection_id: connectionId,
          sender_id: user.id,
          kind: "call",
          body: `${name} started a video meeting.`,
        })
        .then(
          () => undefined,
          () => undefined
        );
    }

    const info: CallJoinInfo = {
      token,
      url: config.url,
      room,
      identity: user.id,
      name,
      expires_at: new Date(now.getTime() + CALL_TOKEN_TTL_SECONDS * 1000).toISOString(),
    };
    return reply(info);
  } catch {
    return reply({ error: "Unable to start the meeting. Please try again." }, 503);
  }
}
