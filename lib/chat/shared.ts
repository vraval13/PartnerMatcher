/**
 * Partner chat & live meetings — types and helpers shared by the server
 * handlers and the browser (no server-only imports here).
 */

export const MAX_MESSAGE_LENGTH = 2000;
export const THREAD_PAGE_SIZE = 50;

export type MessageKind = "text" | "call";

export type ChatMessage = {
  id: string;
  connection_id: string;
  sender_id: string;
  kind: MessageKind;
  body: string;
  created_at: string;
};

export type Conversation = {
  connection_id: string;
  partner_id: string;
  partner_name: string | null;
  session_topic: string | null;
  connected_at: string | null;
  last_message: Pick<ChatMessage, "body" | "kind" | "sender_id" | "created_at"> | null;
  unread_count: number;
  partner_last_read_at: string | null;
};

export type ThreadInfo = {
  id: string;
  status: string;
  session_topic: string | null;
  partner_id: string;
  partner_name: string | null;
  /** Chat and calls are open only while the connection is accepted. */
  can_message: boolean;
};

export type CallJoinInfo = {
  token: string;
  url: string;
  room: string;
  identity: string;
  name: string;
  expires_at: string;
};

/** Collapse runs of blank lines and trim; returns "" for whitespace-only input. */
export function normalizeMessage(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** LiveKit room for a connection. Deterministic, so both partners meet in the same room. */
export function callRoomName(connectionId: string) {
  return `pm-connection-${connectionId}`;
}

/** Insert a message into an ascending list, ignoring duplicates (realtime + POST echo). */
export function mergeMessages<T extends { id: string; created_at: string }>(
  list: T[],
  incoming: T[]
): T[] {
  const byId = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort(
    (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
  );
}
