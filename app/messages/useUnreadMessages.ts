"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

/**
 * Total unread chat messages for the sidebar badge.
 *
 * Refreshes when the route changes (e.g. after reading a thread) and whenever
 * a new message arrives over Supabase Realtime. Realtime applies RLS, so the
 * subscription only ever sees messages from the user's own connections.
 */
export function useUnreadMessages(userId: string, pathname: string) {
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          const res = await fetch("/api/v1/conversations", { cache: "no-store" });
          if (!res.ok) return;
          const data = (await res.json()) as { unread_total?: number };
          if (!cancelled) setUnread(data.unread_total ?? 0);
        } catch {
          // Badge is best effort.
        }
      }, 300);
    };

    refresh();
    const supabase = createClient();
    const channel = supabase
      .channel(`unread:${userId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "connection_messages" },
        (payload) => {
          if ((payload.new as { sender_id?: string }).sender_id !== userId) refresh();
        }
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "connection_reads" }, refresh)
      .subscribe();

    // Threads opened on /messages mark themselves read and broadcast this.
    window.addEventListener("pm:messages-read", refresh);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("pm:messages-read", refresh);
      void supabase.removeChannel(channel);
    };
  }, [userId, pathname]);

  return unread;
}
