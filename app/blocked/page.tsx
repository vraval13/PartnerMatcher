import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { PageLayout } from "@/app/components/PageLayout";
import BlockedUsersClient from "./BlockedUsersClient";

export const instant = false;

export default async function BlockedUsersPage() {
  await connection();
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/signin");

  return (
    <PageLayout user={user}>
      <BlockedUsersClient />
    </PageLayout>
  );
}
