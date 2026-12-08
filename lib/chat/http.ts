/**
 * Partner chat — one-to-one messaging between the two students of an
 * accepted connection.
 *
 *   GET  /api/v1/conversations                     → listConversations
 *   GET  /api/v1/connections/[id]/messages         → getThread
 *   POST /api/v1/connections/[id]/messages         → sendMessage
 *   POST /api/v1/connections/[id]/read             → markThreadRead
 *
 * Every rule is enforced twice: here (clear errors for the UI) and by RLS on
 * connection_messages / connection_reads (see migration
 * 20261128000000_partner_chat.sql), so a direct PostgREST call cannot bypass
 * it. New messages reach the open thread through Supabase Realtime.
 *
 * Handlers take an injected SupabaseClient so they are unit-testable.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createRateLimiter } from "../matching/topic-tags";
import { connectionIsOpen } from "../safety/blocks";
import {
  MAX_MESSAGE_LENGTH,
  THREAD_PAGE_SIZE,
  normalizeMessage,
  type ChatMessage,
  type Conversation,
  type ThreadInfo,
} from "./shared";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MESSAGE_FIELDS = "id,connection_id,sender_id,kind,body,created_at";

export function reply(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function authUser(db: SupabaseClient) {
  const { data, error } = await db.auth.getUser();
  return !error && data.user ? data.user : null;
}

export type ConnectionRow = {
  id: string;
  requester_id: string;
  receiver_id: string;
  status: string;
  session_topic: string | null;
  proposed_start: string | null;
  proposed_end: string | null;
};

/**
 * The connection if the user is one of its two participants, else null.
 * RLS already hides other students' connections; the participant check is
 * defense in depth.
 */
export async function loadConnection(
  db: SupabaseClient,
  connectionId: string,
  userId: string
): Promise<ConnectionRow | null> {
  const { data, error } = await db
    .from("connections")
    .select("id,requester_id,receiver_id,status,session_topic,proposed_start,proposed_end")
    .eq("id", connectionId)
    .maybeSingle();
  if (error) throw error;
  const row = data as ConnectionRow | null;
  if (!row || (row.requester_id !== userId && row.receiver_id !== userId)) return null;
  return row;
}

export function partnerOf(row: ConnectionRow, userId: string) {
  return row.requester_id === userId ? row.receiver_id : row.requester_id;
}

/** Display names come from the students' matching goals (same source as requests). */
export async function displayNames(db: SupabaseClient, userIds: string[]) {
  const names: Record<string, string> = {};
  if (!userIds.length) return names;
  const { data } = await db
    .from("matching_goals")
    .select("user_id,display_name")
    .in("user_id", [...new Set(userIds)])
    .is("archived_at", null);
  for (const g of (data ?? []) as { user_id: string; display_name: string | null }[])
    if (g.user_id && g.display_name && !names[g.user_id]) names[g.user_id] = g.display_name;
  return names;
}

const notFound = () =>
  reply({ error: "Conversation not found.", code: "CONVERSATION_NOT_FOUND" }, 404);
const closed = () =>
  reply(
    {
      error: "You can message only partners whose request was accepted.",
      code: "CHAT_CLOSED",
    },
    409
  );

// ── conversations ────────────────────────────────────────────────────────────

type ConversationRow = {
  connection_id: string;
  partner_id: string;
  session_topic: string | null;
  connected_at: string | null;
  last_body: string | null;
  last_kind: "text" | "call" | null;
  last_sender_id: string | null;
  last_at: string | null;
  unread_count: number | string;
  partner_last_read_at: string | null;
};

export async function listConversations(db: SupabaseClient): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to view your messages." }, 401);

    const { data, error } = await db.rpc("list_conversations");
    if (error) throw error;
    const rows = (data ?? []) as ConversationRow[];
    const names = await displayNames(
      db,
      rows.map((r) => r.partner_id)
    );

    const conversations: Conversation[] = rows.map((r) => ({
      connection_id: r.connection_id,
      partner_id: r.partner_id,
      partner_name: names[r.partner_id] ?? null,
      session_topic: r.session_topic,
      connected_at: r.connected_at,
      last_message:
        r.last_at && r.last_body !== null && r.last_kind && r.last_sender_id
          ? {
              body: r.last_body,
              kind: r.last_kind,
              sender_id: r.last_sender_id,
              created_at: r.last_at,
            }
          : null,
      unread_count: Number(r.unread_count) || 0,
      partner_last_read_at: r.partner_last_read_at,
    }));
    const unread_total = conversations.reduce((sum, c) => sum + c.unread_count, 0);
    return reply({ conversations, unread_total });
  } catch {
    return reply({ error: "Unable to load conversations. Please try again later." }, 503);
  }
}

// ── thread ───────────────────────────────────────────────────────────────────

/**
 * Newest page of messages (ascending), or the page before `?before=<ISO>`.
 * Also returns the partner's read marker for "Seen" receipts.
 */
export async function getThread(
  db: SupabaseClient,
  connectionId: string,
  url: URL
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to view your messages." }, 401);
    if (!UUID.test(connectionId)) return notFound();

    const before = url.searchParams.get("before");
    if (before !== null && Number.isNaN(Date.parse(before)))
      return reply({ error: "before must be an ISO date-time.", code: "INVALID_INPUT" }, 422);
    const requested = Number(url.searchParams.get("limit") ?? THREAD_PAGE_SIZE);
    const limit = Number.isInteger(requested)
      ? Math.min(Math.max(requested, 1), 100)
      : THREAD_PAGE_SIZE;

    const row = await loadConnection(db, connectionId, user.id);
    if (!row) return notFound();
    const partnerId = partnerOf(row, user.id);

    let query = db
      .from("connection_messages")
      .select(MESSAGE_FIELDS)
      .eq("connection_id", connectionId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit + 1);
    if (before) query = query.lt("created_at", new Date(before).toISOString());
    const { data: rows, error } = await query;
    if (error) throw error;

    const page = (rows ?? []) as ChatMessage[];
    const has_more = page.length > limit;
    const messages = page.slice(0, limit).reverse();

    const { data: reads, error: readError } = await db
      .from("connection_reads")
      .select("user_id,last_read_at")
      .eq("connection_id", connectionId);
    if (readError) throw readError;
    const partnerRead = ((reads ?? []) as { user_id: string; last_read_at: string }[]).find(
      (r) => r.user_id === partnerId
    );

    const names = await displayNames(db, [partnerId]);
    const connection: ThreadInfo = {
      id: row.id,
      status: row.status,
      session_topic: row.session_topic,
      partner_id: partnerId,
      partner_name: names[partnerId] ?? null,
      can_message: row.status === "accepted" && (await connectionIsOpen(db, connectionId)),
    };
    return reply({
      connection,
      messages,
      has_more,
      me: user.id,
      partner_last_read_at: partnerRead?.last_read_at ?? null,
    });
  } catch {
    return reply({ error: "Unable to load this conversation. Please try again later." }, 503);
  }
}

// ── send ─────────────────────────────────────────────────────────────────────

const messageLimiter = createRateLimiter(30, 60_000);

export async function sendMessage(
  db: SupabaseClient,
  connectionId: string,
  request: Request,
  allow: (key: string) => boolean = messageLimiter
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to send messages." }, 401);
    if (!UUID.test(connectionId)) return notFound();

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
    if (body.length > MAX_MESSAGE_LENGTH) {
      const message = `Messages can be up to ${MAX_MESSAGE_LENGTH} characters.`;
      return reply(
        { error: message, code: "MESSAGE_TOO_LONG", field_errors: [{ field: "body", message }] },
        422
      );
    }

    const row = await loadConnection(db, connectionId, user.id);
    if (!row) return notFound();
    if (row.status !== "accepted") return closed();
    if (!allow(user.id))
      return reply(
        { error: "You're sending messages too quickly. Wait a moment.", code: "RATE_LIMITED" },
        429
      );

    const { data, error } = await db
      .from("connection_messages")
      .insert({ connection_id: connectionId, sender_id: user.id, kind: "text", body })
      .select(MESSAGE_FIELDS)
      .single();
    // RLS refuses the insert when either student has blocked the other.
    if (error?.code === "42501")
      return reply(
        { error: "You can't message this student.", code: "INTERACTION_UNAVAILABLE" },
        403
      );
    if (error) throw error;
    return reply({ message: data as ChatMessage }, 201);
  } catch {
    return reply({ error: "Unable to send your message. Please try again." }, 503);
  }
}

// ── read receipts ────────────────────────────────────────────────────────────

export async function markThreadRead(
  db: SupabaseClient,
  connectionId: string,
  now = new Date()
): Promise<Response> {
  try {
    const user = await authUser(db);
    if (!user) return reply({ error: "Sign in to view your messages." }, 401);
    if (!UUID.test(connectionId)) return notFound();
    const row = await loadConnection(db, connectionId, user.id);
    if (!row) return notFound();

    const last_read_at = now.toISOString();
    const { error } = await db
      .from("connection_reads")
      .upsert(
        { connection_id: connectionId, user_id: user.id, last_read_at },
        { onConflict: "connection_id,user_id" }
      );
    if (error) throw error;
    return reply({ last_read_at });
  } catch {
    return reply({ error: "Unable to update read status." }, 503);
  }
}
