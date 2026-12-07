/**
 * US-28 — group video meetings (LiveKit), for authorized study group members.
 *
 *   POST /api/v1/groups/[id]/call → createGroupCallToken
 *
 * Same shape as the one-to-one meeting signer in lib/chat/call.ts, with the
 * group membership check in place of the connection check:
 *
 *   sign in → valid id → current member → LiveKit configured → rate limit →
 *   token for exactly one room (pm-group-<id>) → optional "call" message so
 *   the other members see an invitation.
 *
 * A student who left or was removed fails the membership check, so no token is
 * ever minted for them (AC 3, AC 4). Tokens are short-lived, which also bounds
 * how long a token minted before a removal stays usable.
 *
 * LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET are read on the server
 * only — never expose them through a NEXT_PUBLIC_ variable.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createRateLimiter } from "../matching/topic-tags";
import {
  CALL_TOKEN_TTL_SECONDS,
  liveKitConfigFromEnv,
  signCallToken,
  type LiveKitConfig,
} from "../chat/call";
import { authUser, reply } from "../chat/http";
import type { CallJoinInfo } from "../chat/shared";
import { loadGroupAccess, groupNotFound } from "./http";
import { groupRoomName } from "./shared";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const groupCallLimiter = createRateLimiter(10, 60_000);

export async function createGroupCallToken(
  db: SupabaseClient,
  groupId: string,
  request: Request,
  {
    config = liveKitConfigFromEnv(),
    allow = groupCallLimiter,
    now = new Date(),
  }: { config?: LiveKitConfig | null; allow?: (key: string) => boolean; now?: Date } = {}
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to join a group meeting." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();

    // Body is optional: { announce: true } posts the invitation in group chat.
    let announce = false;
    const raw = await request.text().catch(() => "");
    if (raw.trim()) {
      try {
        const payload = JSON.parse(raw) as Record<string, unknown>;
        announce = payload?.announce === true;
      } catch {
        return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
      }
    }

    const access = await loadGroupAccess(db, groupId, user.id);
    if (access === "missing") return groupNotFound();
    if (access === "denied")
      return reply(
        {
          error: "Group video is available to members of this study group only.",
          code: "NOT_GROUP_MEMBER",
        },
        403
      );

    if (!config)
      return reply(
        {
          error: "Group video meetings are not configured yet. Use the chat for now.",
          code: "CALL_UNAVAILABLE",
        },
        503
      );

    if (!allow(user.id))
      return reply(
        { error: "You're starting meetings too quickly. Wait a moment.", code: "RATE_LIMITED" },
        429
      );

    const me = access.members.find((m) => m.is_me);
    const name = me?.display_name || user.email?.split("@")[0] || "Study partner";
    const room = groupRoomName(groupId);
    const token = await signCallToken(config, { room, identity: user.id, name });

    if (announce) {
      // Best effort: a failed notice must not stop the meeting.
      await db
        .from("group_messages")
        .insert({
          group_id: groupId,
          sender_id: user.id,
          kind: "call",
          body: `${name} started a group video meeting.`,
        })
        .then(undefined, () => undefined);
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
    return reply({ error: "Unable to start the group meeting. Please try again." }, 503);
  }
}
