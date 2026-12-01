import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { PageLayout } from "@/app/components/PageLayout";
import SessionsClient from "./SessionsClient";

export const metadata: Metadata = {
  title: "Study sessions",
  description: "Review your accepted study sessions and confirm whether they took place.",
};

export default function SessionsPage() {
  return (
    <Suspense
      fallback={
        <p className="p-8" role="status">
          Loading study sessions…
        </p>
      }
    >
      <SignedInSessions />
    </Suspense>
  );
}

async function SignedInSessions() {
  await connection();
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/signin");

  return (
    <PageLayout user={user}>
      <SessionsClient />
    </PageLayout>
  );
}
