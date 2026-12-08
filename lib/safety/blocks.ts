/**
 * US-30 — block checks used by other features.
 *
 * The database enforces blocks; these helpers cover the paths that write
 * nothing (search results, video tokens). A database without the US-30
 * migration has no blocks, so a missing table or function is not an error.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

const NOT_INSTALLED = new Set(["42P01", "42883", "PGRST202", "PGRST205"]);

/** Students the caller has blocked. */
export async function blockedUserIds(db: SupabaseClient, userId: string): Promise<Set<string>> {
  const { data, error } = await db
    .from("user_blocks")
    .select("blocked_id")
    .eq("blocker_id", userId);
  if (error) {
    if (NOT_INSTALLED.has(error.code)) return new Set();
    throw error;
  }
  return new Set(((data ?? []) as { blocked_id: string }[]).map((row) => row.blocked_id));
}

/** False when a block closes an otherwise accepted connection. */
export async function connectionIsOpen(db: SupabaseClient, connectionId: string) {
  // GET: this is a read-only (stable) function.
  const { data, error } = await db.rpc(
    "connection_is_open",
    { p_connection_id: connectionId },
    { get: true }
  );
  if (error) {
    if (NOT_INSTALLED.has(error.code)) return true;
    throw error;
  }
  return data !== false;
}
