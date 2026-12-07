/**
 * US-28 — Group chat for study groups (US-21 groups, US-26 chat patterns).
 *
 *   GET  /api/v1/groups                      → listGroupChats
 *   GET  /api/v1/groups/[id]/messages        → getGroupThread
 *   POST /api/v1/groups/[id]/messages        → sendGroupMessage
 *   POST /api/v1/groups/[id]/read            → markGroupRead
 *   GET  /api/v1/groups/[id]/members         → getGroupMembers
 *   DELETE /api/v1/groups/[id]/members       → removeGroupMember  (owner only)
 *   POST /api/v1/groups/[id]/leave           → leaveGroup
 *
 * Every rule is enforced twice: here (clear errors for the UI) and by RLS on
 * group_messages / group_reads, which resolve membership through
 * public.is_study_group_member (see migration 20261206000000_us28_group_chat_video.sql).
 * A direct PostgREST call therefore cannot bypass it, and leaving or being
 * removed revokes reads, writes, realtime and video in one step.
 *
 * Handlers take an injected SupabaseClient so they are unit-testable.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createRateLimiter } from "../matching/topic-tags";
import { authUser, displayNames, reply } from "../chat/http";
import { normalizeMessage } from "../chat/shared";
import {
  GROUP_THREAD_PAGE_SIZE,
  MAX_GROUP_MESSAGE_LENGTH,
  groupGoalLabel,
  type GroupChatSummary,
  type GroupGoal,
  type GroupMember,
  type GroupMessage,
  type GroupThreadInfo,
} from "./shared";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MESSAGE_FIELDS = "id,group_id,sender_id,kind,body,created_at";
const GROUP_FIELDS =
  "id,matching_goal_id,created_by,capacity,participant_count," +
  "matching_goals(category,mode,institution,course_code,topic,assignment_id,exam_date,subject_or_skill)";

export { reply, authUser };

/** Missing group and "you are not a member" answer alike: non-members learn nothing. */
export const groupNotFound = () =>
  reply({ error: "Study group not found.", code: "GROUP_NOT_FOUND" }, 404);

const notAMember = () =>
  reply(
    {
      error: "Group chat and video are available to members of this study group only.",
      code: "NOT_GROUP_MEMBER",
    },
    403
  );

export type GroupRow = {
  id: string;
  matching_goal_id: string;
  created_by: string;
  capacity: number;
  participant_count: number;
  matching_goals: GroupGoal | GroupGoal[] | null;
};

type MemberRow = { user_id: string; joined_at: string };

export type GroupAccess = {
  group: GroupRow;
  /** Current members, oldest first, with display names resolved. */
  members: GroupMember[];
  is_owner: boolean;
};

/**
 * The group plus its member list, but only for a current member — the one
 * authorization gate every group chat and video path goes through (AC 1, 3, 4).
 * Returns "missing" for an unknown group and "denied" once the viewer's
 * membership row is gone (left or removed).
 */
export async function loadGroupAccess(
  db: SupabaseClient,
  groupId: string,
  userId: string
): Promise<GroupAccess | "missing" | "denied"> {
  const { data: group, error } = await db
    .from("study_groups")
    .select(GROUP_FIELDS)
    .eq("id", groupId)
    .maybeSingle();
  if (error) throw error;
  if (!group) return "missing";

  const { data: rows, error: memberError } = await db
    .from("study_group_members")
    .select("user_id,joined_at")
    .eq("group_id", groupId)
    .order("joined_at", { ascending: true });
  if (memberError) throw memberError;

  const memberRows = (rows ?? []) as MemberRow[];
  // RLS already hides other groups' rosters; the explicit check is the one
  // that decides, so a policy change can never silently widen access.
  if (!memberRows.some((m) => m.user_id === userId)) return "denied";

  const row = group as unknown as GroupRow;
  const names = await displayNames(
    db,
    memberRows.map((m) => m.user_id)
  );
  return {
    group: row,
    members: memberRows.map((m) => ({
      user_id: m.user_id,
      display_name: names[m.user_id] ?? null,
      joined_at: m.joined_at,
      is_owner: m.user_id === row.created_by,
      is_me: m.user_id === userId,
    })),
    is_owner: row.created_by === userId,
  };
}

function threadInfo(access: GroupAccess): GroupThreadInfo {
  return {
    id: access.group.id,
    goal_label: groupGoalLabel(access.group.matching_goals),
    capacity: access.group.capacity,
    participant_count: access.group.participant_count,
    created_by: access.group.created_by,
    can_message: true,
    is_owner: access.is_owner,
  };
}

// ── my group chats ───────────────────────────────────────────────────────────

type ChatRow = {
  group_id: string;
  matching_goal_id: string;
  created_by: string;
  capacity: number;
  participant_count: number;
  joined_at: string;
  last_body: string | null;
  last_kind: GroupMessage["kind"] | null;
  last_sender_id: string | null;
  last_at: string | null;
  unread_count: number | string;
};

export async function listGroupChats(db: SupabaseClient): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to view your group chats." }, 401);

    const { data, error } = await db.rpc("list_study_group_chats");
    if (error) throw error;
    const rows = (data ?? []) as ChatRow[];

    const goals = new Map<string, GroupGoal>();
    if (rows.length) {
      const { data: goalRows, error: goalError } = await db
        .from("matching_goals")
        .select(
          "id,category,mode,institution,course_code,topic,assignment_id,exam_date,subject_or_skill"
        )
        .in("id", [...new Set(rows.map((r) => r.matching_goal_id))]);
      if (goalError) throw goalError;
      for (const g of (goalRows ?? []) as (GroupGoal & { id: string })[]) goals.set(g.id, g);
    }

    const names = await displayNames(
      db,
      rows.map((r) => r.last_sender_id).filter((id): id is string => Boolean(id))
    );

    const groups: GroupChatSummary[] = rows.map((r) => ({
      group_id: r.group_id,
      goal_label: groupGoalLabel(goals.get(r.matching_goal_id) ?? null),
      created_by: r.created_by,
      capacity: Number(r.capacity),
      participant_count: Number(r.participant_count),
      joined_at: r.joined_at,
      last_message:
        r.last_at && r.last_body !== null && r.last_kind
          ? {
              body: r.last_body,
              kind: r.last_kind,
              sender_id: r.last_sender_id,
              created_at: r.last_at,
            }
          : null,
      last_sender_name: r.last_sender_id ? (names[r.last_sender_id] ?? null) : null,
      unread_count: Number(r.unread_count) || 0,
    }));
    const unread_total = groups.reduce((sum, g) => sum + g.unread_count, 0);
    return reply({ groups, unread_total, me: user.id });
  } catch {
    return reply({ error: "Unable to load your group chats. Please try again later." }, 503);
  }
}

// ── thread ───────────────────────────────────────────────────────────────────

/**
 * Newest page of group messages (ascending), or the page before `?before=<ISO>`,
 * plus the roster and everyone's read markers. Members only (AC 1).
 */
export async function getGroupThread(
  db: SupabaseClient,
  groupId: string,
  url: URL
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to view your group chats." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();

    const before = url.searchParams.get("before");
    if (before !== null && Number.isNaN(Date.parse(before)))
      return reply({ error: "before must be an ISO date-time.", code: "INVALID_INPUT" }, 422);
    const requested = Number(url.searchParams.get("limit") ?? GROUP_THREAD_PAGE_SIZE);
    const limit = Number.isInteger(requested)
      ? Math.min(Math.max(requested, 1), 100)
      : GROUP_THREAD_PAGE_SIZE;

    const access = await loadGroupAccess(db, groupId, user.id);
    if (access === "missing") return groupNotFound();
    if (access === "denied") return notAMember();

    let query = db
      .from("group_messages")
      .select(MESSAGE_FIELDS)
      .eq("group_id", groupId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit + 1);
    if (before) query = query.lt("created_at", new Date(before).toISOString());
    const { data: rows, error } = await query;
    if (error) throw error;

    const page = (rows ?? []) as GroupMessage[];
    const has_more = page.length > limit;
    const messages = page.slice(0, limit).reverse();

    const { data: reads, error: readError } = await db
      .from("group_reads")
      .select("user_id,last_read_at")
      .eq("group_id", groupId);
    if (readError) throw readError;

    return reply({
      group: threadInfo(access),
      members: access.members,
      messages,
      has_more,
      me: user.id,
      reads: (reads ?? []) as { user_id: string; last_read_at: string }[],
    });
  } catch {
    return reply({ error: "Unable to load this group chat. Please try again later." }, 503);
  }
}

// ── send ─────────────────────────────────────────────────────────────────────

const groupMessageLimiter = createRateLimiter(30, 60_000);

export async function sendGroupMessage(
  db: SupabaseClient,
  groupId: string,
  request: Request,
  allow: (key: string) => boolean = groupMessageLimiter
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to send messages." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
    }
    const raw =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>).body : null;
    const body = normalizeMessage(raw);
    if (!body) {
      const message = "Write a message first.";
      return reply(
        { error: message, code: "EMPTY_MESSAGE", field_errors: [{ field: "body", message }] },
        422
      );
    }
    if (body.length > MAX_GROUP_MESSAGE_LENGTH) {
      const message = `Messages can be up to ${MAX_GROUP_MESSAGE_LENGTH} characters.`;
      return reply(
        { error: message, code: "MESSAGE_TOO_LONG", field_errors: [{ field: "body", message }] },
        422
      );
    }

    const access = await loadGroupAccess(db, groupId, user.id);
    if (access === "missing") return groupNotFound();
    if (access === "denied") return notAMember();
    if (!allow(user.id))
      return reply(
        { error: "You're sending messages too quickly. Wait a moment.", code: "RATE_LIMITED" },
        429
      );

    const { data, error } = await db
      .from("group_messages")
      .insert({ group_id: groupId, sender_id: user.id, kind: "text", body })
      .select(MESSAGE_FIELDS)
      .single();
    if (error) throw error;
    return reply({ message: data as GroupMessage }, 201);
  } catch {
    return reply({ error: "Unable to send your message. Please try again." }, 503);
  }
}

// ── read receipts ────────────────────────────────────────────────────────────

export async function markGroupRead(
  db: SupabaseClient,
  groupId: string,
  now = new Date()
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to view your group chats." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();

    const access = await loadGroupAccess(db, groupId, user.id);
    if (access === "missing") return groupNotFound();
    if (access === "denied") return notAMember();

    const last_read_at = now.toISOString();
    const { error } = await db
      .from("group_reads")
      .upsert(
        { group_id: groupId, user_id: user.id, last_read_at },
        { onConflict: "group_id,user_id" }
      );
    if (error) throw error;
    return reply({ last_read_at });
  } catch {
    return reply({ error: "Unable to update read status." }, 503);
  }
}

// ── roster ───────────────────────────────────────────────────────────────────

export async function getGroupMembers(db: SupabaseClient, groupId: string): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to view your group chats." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();

    const access = await loadGroupAccess(db, groupId, user.id);
    if (access === "missing") return groupNotFound();
    if (access === "denied") return notAMember();

    return reply({ group: threadInfo(access), members: access.members, me: user.id });
  } catch {
    return reply({ error: "Unable to load the group members." }, 503);
  }
}

// ── membership changes (AC 4) ────────────────────────────────────────────────

/** Map a Postgres error raised by the leave/remove functions to an HTTP reply. */
function membershipError(error: { message?: string; code?: string } | null): Response {
  const text = `${error?.message ?? ""} ${error?.code ?? ""}`.toUpperCase();
  if (text.includes("GROUP_NOT_FOUND")) return groupNotFound();
  if (text.includes("NOT_GROUP_MEMBER"))
    return reply(
      { error: "That student is not in this study group.", code: "NOT_GROUP_MEMBER" },
      404
    );
  if (text.includes("NOT_GROUP_OWNER"))
    return reply(
      {
        error: "Only the student who created the group can remove members.",
        code: "NOT_GROUP_OWNER",
      },
      403
    );
  if (text.includes("REMOVE_SELF_NOT_ALLOWED"))
    return reply(
      { error: "Use “Leave group” to remove yourself.", code: "REMOVE_SELF_NOT_ALLOWED" },
      422
    );
  if (text.includes("SIGN IN"))
    return reply({ error: "Sign in to manage your study groups." }, 401);
  return reply({ error: "Unable to update the group. Please try again." }, 503);
}

export async function leaveGroup(db: SupabaseClient, groupId: string): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to manage your study groups." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();

    const { error } = await db.rpc("leave_study_group", { target_group_id: groupId });
    if (error) return membershipError(error);
    return reply({
      group_id: groupId,
      left: true,
      message: "You left the study group. Its chat and video are now closed to you.",
    });
  } catch {
    return reply({ error: "Unable to leave the group. Please try again." }, 503);
  }
}

export async function removeGroupMember(
  db: SupabaseClient,
  groupId: string,
  request: Request
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to manage your study groups." }, 401);
    if (!UUID.test(groupId)) return groupNotFound();

    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 422);
    }
    const targetId =
      payload && typeof payload === "object"
        ? (payload as Record<string, unknown>).user_id
        : undefined;
    if (typeof targetId !== "string" || !UUID.test(targetId)) {
      const message = "Choose a member to remove.";
      return reply(
        { error: message, code: "INVALID_INPUT", field_errors: [{ field: "user_id", message }] },
        422
      );
    }

    const { error } = await db.rpc("remove_study_group_member", {
      target_group_id: groupId,
      target_user_id: targetId,
    });
    if (error) return membershipError(error);
    return reply({
      group_id: groupId,
      removed_user_id: targetId,
      message: "Member removed. Their access to this group's chat and video is revoked.",
    });
  } catch {
    return reply({ error: "Unable to update the group. Please try again." }, 503);
  }
}
