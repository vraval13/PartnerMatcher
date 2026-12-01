export const instant = false;

import type { Metadata } from "next";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import AssistantClient from "./AssistantClient";

export const metadata: Metadata = {
  title: "Study Buddy",
  description:
    "An AI agent that finds partners, plans sessions and drafts requests using PartnerMatcher's tools.",
};

export default async function AssistantPage() {
  await connection();
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/signin");

  return <AssistantClient user={user} aiConfigured={Boolean(process.env.GEMINI_API_KEY)} />;
}
