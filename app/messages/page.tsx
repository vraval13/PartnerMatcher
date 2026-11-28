export const instant = false;

import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import MessagesClient from "./MessagesClient";

export const metadata: Metadata = {
  title: "Messages",
  description: "Chat one-to-one with your study partners and start video meetings.",
};

export default async function MessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ c?: string | string[]; notes?: string | string[] }>;
}) {
  await connection();

  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/signin");

  const { c, notes } = await searchParams;
  const initialId = typeof c === "string" ? c : null;

  return (
    <MessagesClient
      user={user}
      initialConversationId={initialId}
      initialNotesOpen={Boolean(initialId) && notes === "1"}
    />
  );
}
