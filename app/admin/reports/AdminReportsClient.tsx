"use client";

/** US-30 — administrator review of user reports. */
import { useEffect, useState } from "react";
import { REPORT_REASONS, type AdminReport } from "@/lib/safety/shared";

const FILTERS = ["open", "reviewed", "dismissed"] as const;

export default function AdminReportsClient() {
  const [status, setStatus] = useState<AdminReport["status"]>("open");
  const [reports, setReports] = useState<AdminReport[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(`/api/v1/admin/reports?status=${status}`);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (cancelled) return;
        setReports(data.reports);
        setError("");
      } catch (e) {
        if (!cancelled) setError((e as Error).message || "Unable to load reports.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status]);

  async function resolve(id: string, next: "reviewed" | "dismissed") {
    setError("");
    try {
      const response = await fetch(`/api/v1/admin/reports/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setReports((list) => list?.filter((r) => r.id !== id) ?? null);
    } catch (e) {
      setError((e as Error).message || "Unable to update the report.");
    }
  }

  return (
    <div className="px-4 py-8 sm:px-8 lg:px-10">
      <div className="mx-auto max-w-3xl space-y-5">
        <h1 className="text-2xl font-bold" style={{ color: "var(--text-heading)" }}>
          User reports
        </h1>

        <div className="flex gap-2">
          {FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={status === value}
              onClick={() => {
                if (value === status) return;
                setReports(null);
                setStatus(value);
              }}
              className="rounded-xl border px-4 py-2 text-sm font-semibold capitalize"
              style={
                status === value
                  ? { backgroundColor: "var(--brand)", color: "var(--brand-fg)" }
                  : { borderColor: "var(--border-card)", color: "var(--text-muted)" }
              }
            >
              {value}
            </button>
          ))}
        </div>

        {error && (
          <p role="alert" className="text-sm" style={{ color: "#dc2626" }}>
            {error}
          </p>
        )}
        {!reports && !error && (
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>
            Loading…
          </p>
        )}
        {reports?.length === 0 && (
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>
            No {status} reports.
          </p>
        )}

        {reports?.map((report) => (
          <article
            key={report.id}
            className="space-y-3 rounded-2xl border p-5 text-sm"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-card)",
              color: "var(--text-heading)",
            }}
          >
            <div>
              <h2 className="font-semibold">
                {REPORT_REASONS.find((r) => r.value === report.reason)?.label ?? report.reason}
              </h2>
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                {new Date(report.created_at).toLocaleString()}
              </p>
            </div>
            <dl className="space-y-1">
              <div>
                <dt className="inline font-semibold">Reported: </dt>
                <dd className="inline">
                  {report.reported_name || "Unnamed student"} ({report.reported_id}) —{" "}
                  {report.reports_against} report(s) in total
                </dd>
              </div>
              <div>
                <dt className="inline font-semibold">Reported by: </dt>
                <dd className="inline">
                  {report.reporter_name || "Unnamed student"} ({report.reporter_id})
                </dd>
              </div>
            </dl>
            {report.description && <p className="whitespace-pre-wrap">{report.description}</p>}
            {report.evidence.length > 0 && (
              <details>
                <summary className="cursor-pointer font-semibold">
                  Attached chat messages ({report.evidence.length})
                </summary>
                <ul className="mt-2 space-y-2">
                  {report.evidence.map((item) => (
                    <li
                      key={item.id}
                      className="rounded-xl px-3 py-2"
                      style={{ backgroundColor: "var(--bg-row)" }}
                    >
                      <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                        {item.sender_id === report.reported_id ? "Reported user" : "Reporter"} ·{" "}
                        {new Date(item.created_at).toLocaleString()}
                      </p>
                      <p className="whitespace-pre-wrap break-words">{item.body}</p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {report.status === "open" && (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => resolve(report.id, "reviewed")}
                  className="rounded-xl px-4 py-2 font-semibold"
                  style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
                >
                  Mark reviewed
                </button>
                <button
                  type="button"
                  onClick={() => resolve(report.id, "dismissed")}
                  className="rounded-xl border px-4 py-2 font-semibold"
                  style={{ borderColor: "var(--border-card)", color: "var(--text-muted)" }}
                >
                  Dismiss
                </button>
              </div>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
