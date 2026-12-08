import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { PageLayout } from "@/app/components/PageLayout";
import { REPORT_REASONS } from "@/lib/safety/shared";
import { createClient } from "@/lib/supabase/server";

export const instant = false;

export const metadata: Metadata = { title: "Report updates" };

export default async function ReportUpdatesPage() {
  await connection();
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/signin");

  const { data: reports, error } = await db
    .from("user_reports")
    .select("id,reason,status,created_at,reviewed_at")
    .in("status", ["reviewed", "dismissed"])
    .not("reviewed_at", "is", null)
    .order("reviewed_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(50);

  const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

  return (
    <PageLayout user={user}>
      <section className="mx-auto max-w-2xl space-y-5 px-4 py-8 sm:px-8">
        <header>
          <Link
            href="/messages"
            className="text-sm font-semibold hover:underline"
            style={{ color: "var(--brand-strong)" }}
          >
            ← Back to Messages
          </Link>
          <h1 className="mt-3 text-2xl font-bold" style={{ color: "var(--text-heading)" }}>
            Report updates
          </h1>
        </header>

        {error && (
          <p role="alert" className="text-sm" style={{ color: "var(--text-sub)" }}>
            Report updates are unavailable right now. Please try again later.
          </p>
        )}
        {reports?.length === 0 && (
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>
            No report updates yet. Updates appear here after an administrator processes your report.
          </p>
        )}
        {!!reports?.length && (
          <ul className="space-y-3">
            {reports.map((report) => {
              const reviewed = report.status === "reviewed";
              const reason = REPORT_REASONS.find(({ value }) => value === report.reason)?.label;
              return (
                <li
                  key={report.id}
                  className="space-y-2 rounded-2xl border p-5"
                  style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" }}
                >
                  <h2 className="font-semibold" style={{ color: "var(--text-heading)" }}>
                    {reviewed
                      ? "An administrator reviewed your report"
                      : "An administrator dismissed your report"}
                  </h2>
                  <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                    {reason && <>{reason} · </>}
                    Submitted{" "}
                    <time dateTime={report.created_at}>
                      {date.format(new Date(report.created_at))}
                    </time>
                    {" · Updated "}
                    <time dateTime={report.reviewed_at}>
                      {date.format(new Date(report.reviewed_at))}
                    </time>
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </PageLayout>
  );
}
