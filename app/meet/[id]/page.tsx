export const instant = false;

import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { displayNames, loadConnection, partnerOf } from "@/lib/chat/http";
import MeetClient from "./MeetClient";

export const metadata: Metadata = {
  title: "Video meeting",
  description: "Live study session with your partner.",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function MeetPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ start?: string | string[] }>;
}) {
  await connection();
  const { id } = await params;
  const { start } = await searchParams;

  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/signin");

  const row = UUID.test(id) ? await loadConnection(db, id, user.id).catch(() => null) : null;
  if (!row || row.status !== "accepted") {
    return (
      <main
        className="flex min-h-screen items-center justify-center p-8 text-center"
        style={{ backgroundColor: "var(--bg-page)", color: "var(--text-page)" }}
      >
        <div>
          <h1 className="text-xl font-bold" style={{ color: "var(--text-heading)" }}>
            Meeting unavailable
          </h1>
          <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>
            You can meet only partners whose connection request was accepted.
          </p>
          <Link
            href="/messages"
            className="mt-6 inline-block rounded-xl px-4 py-2 text-sm font-semibold"
            style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
          >
            Back to messages
          </Link>
        </div>
      </main>
    );
  }

  const partnerId = partnerOf(row, user.id);
  const names = await displayNames(db, [user.id, partnerId]);

  return (
    <MeetClient
      connectionId={id}
      announce={start === "1"}
      myName={names[user.id] || user.email?.split("@")[0] || "Study partner"}
      partnerName={names[partnerId] ?? "your study partner"}
      sessionTopic={row.session_topic}
      scheduledStart={row.proposed_start}
      scheduledEnd={row.proposed_end}
    />
  );
}
