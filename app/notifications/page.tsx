export const instant = false;

import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { NotificationsClient } from "./NotificationsClient";

export const metadata: Metadata = {
  title: "Notifications",
  description: "Activity on your study connection requests.",
};

export default async function NotificationsPage() {
  await connection();

  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();

  if (!user) redirect("/signin");

  return <NotificationsClient user={user} />;
}
