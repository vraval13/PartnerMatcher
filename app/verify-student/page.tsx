export const instant = false;

import type { Metadata } from "next";
import { connection } from "next/server";
import { VerifyStudentClient } from "./VerifyStudentClient";

export const metadata: Metadata = {
  title: "Verify student email",
  description: "Confirm your institutional email to get the verified student badge.",
  // The token is in the URL — never leak it to other sites via the Referer header.
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * US-20 AC2 — landing page for the emailed link. Opening the link does NOT
 * consume the token (email scanners prefetch links); the student confirms
 * with a button, which POSTs the token to /api/v1/verification/confirm.
 * Works signed out: the single-use token identifies the account.
 */
export default async function VerifyStudentPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  await connection();
  const { token } = await searchParams;
  return <VerifyStudentClient token={typeof token === "string" ? token : ""} />;
}
