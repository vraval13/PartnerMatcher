export const instant = false;

import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { loadGroupAccess } from "@/lib/groups/http";
import { groupGoalLabel } from "@/lib/groups/shared";
import GroupMeetClient from "./GroupMeetClient";

export const metadata: Metadata = {
  title: "Group video meeting",
  description: "Live study session with your study group.",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function GroupMeetPage({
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

  // AC 3 / AC 4 — non-members (including students who left or were removed)
  // never see the room, and the token endpoint would refuse them anyway.
  const access = UUID.test(id)
    ? await loadGroupAccess(db, id, user.id).catch(() => "missing" as const)
    : ("missing" as const);

  if (access === "missing" || access === "denied") {
    return (
      <main
        className="flex min-h-screen items-center justify-center p-8 text-center"
        style={{ backgroundColor: "var(--bg-page)", color: "var(--text-page)" }}
      >
        <div className="max-w-md">
          <h1 className="text-xl font-bold" style={{ color: "var(--text-heading)" }}>
            Group meeting unavailable
          </h1>
          <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>
            {access === "denied"
              ? "Group video meetings are open to current members of the study group only."
              : "This study group no longer exists, or the link is incorrect."}
          </p>
          <Link
            href="/groups"
            className="mt-6 inline-block rounded-xl px-4 py-2 text-sm font-semibold"
            style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
          >
            Back to study groups
          </Link>
        </div>
      </main>
    );
  }

  const me = access.members.find((m) => m.is_me);

  return (
    <GroupMeetClient
      groupId={id}
      announce={start === "1"}
      myName={me?.display_name || user.email?.split("@")[0] || "Study partner"}
      goalLabel={groupGoalLabel(access.group.matching_goals)}
      memberCount={access.members.length}
    />
  );
}
