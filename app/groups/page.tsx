import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { PageLayout } from "@/app/components/PageLayout";
import { GroupsClient } from "./GroupsClient";

export const metadata: Metadata = {
  title: "Study Groups",
  description: "Create or join a small group study session around your active learning goals.",
};

export default function GroupsPage() {
  return (
    <Suspense
      fallback={
        <p className="p-8" role="status">
          Loading study groups…
        </p>
      }
    >
      <SignedInGroups />
    </Suspense>
  );
}

async function SignedInGroups() {
  await connection();
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/signin");

  return (
    <PageLayout user={user}>
      <GroupsClient userId={user.id} />
    </PageLayout>
  );
}
