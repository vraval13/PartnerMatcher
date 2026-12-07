export const instant = false;

import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { PageLayout } from "@/app/components/PageLayout";
import { loadGroupAccess } from "@/lib/groups/http";
import { groupGoalLabel } from "@/lib/groups/shared";
import GroupChatClient from "./GroupChatClient";

export const metadata: Metadata = {
  title: "Study group chat",
  description: "Chat with your study group and start a group video meeting.",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function GroupChatPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;

  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/signin");

  // AC 1 / AC 4 — the page itself refuses non-members, so a stale link or a
  // removed member never reaches the chat UI.
  const access = UUID.test(id)
    ? await loadGroupAccess(db, id, user.id).catch(() => "missing" as const)
    : ("missing" as const);

  if (access === "missing" || access === "denied") {
    return (
      <PageLayout user={user}>
        <div className="flex min-h-[70vh] items-center justify-center px-4 py-10 text-center">
          <div className="max-w-md">
            <h1 className="text-xl font-bold" style={{ color: "var(--text-heading)" }}>
              {access === "denied" ? "You are not in this study group" : "Study group not found"}
            </h1>
            <p className="mt-2 text-sm" style={{ color: "var(--text-muted)" }}>
              {access === "denied"
                ? "Group chat and video are open to current members only. If you left the group or were removed, join it again from Study Groups."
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
        </div>
      </PageLayout>
    );
  }

  return (
    <PageLayout user={user}>
      <GroupChatClient
        groupId={id}
        me={user.id}
        goalLabel={groupGoalLabel(access.group.matching_goals)}
        initialMembers={access.members}
        isOwner={access.is_owner}
        capacity={access.group.capacity}
      />
    </PageLayout>
  );
}
