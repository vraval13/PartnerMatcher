import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { PageLayout } from "@/app/components/PageLayout";
import AdminReportsClient from "./AdminReportsClient";

export const instant = false;

export default async function AdminReportsPage() {
  await connection();
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/signin");

  // The database enforces this again on every read and update.
  const { data: isAdmin } = await db.rpc("is_app_admin");
  if (isAdmin !== true) notFound();

  return (
    <PageLayout user={user}>
      <AdminReportsClient />
    </PageLayout>
  );
}
