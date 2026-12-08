"use client";

/** US-30 — the signed-in student's blocked users, with unblock and report. */
import { useEffect, useState } from "react";
import Link from "next/link";
import { UserSafetyActions } from "@/app/components/UserSafetyActions";
import type { BlockedUser } from "@/lib/safety/shared";

export default function BlockedUsersClient() {
  const [users, setUsers] = useState<BlockedUser[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/v1/blocks");
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (!cancelled) setUsers(data.blocked);
      } catch (e) {
        if (!cancelled)
          setError((e as Error).message || "Unable to load your blocked users. Please try again.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="px-4 py-8 sm:px-8 lg:px-10">
      <div className="mx-auto max-w-2xl space-y-5">
        <div>
          <h1 className="text-2xl font-bold" style={{ color: "var(--text-heading)" }}>
            Blocked users
          </h1>
          <p className="mt-1 text-sm" style={{ color: "var(--text-muted)" }}>
            Blocked students can&apos;t send you requests or messages.{" "}
            <Link href="/profile" className="font-semibold hover:underline">
              Back to profile
            </Link>
          </p>
        </div>

        {notice && (
          <p role="status" className="text-sm" style={{ color: "var(--brand-strong)" }}>
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm" style={{ color: "#dc2626" }}>
            {error}
          </p>
        )}
        {!users && !error && (
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>
            Loading…
          </p>
        )}
        {users?.length === 0 && (
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>
            You haven&apos;t blocked anyone.
          </p>
        )}

        <ul className="space-y-3">
          {users?.map((user) => (
            <li
              key={user.user_id}
              className="rounded-2xl border p-5"
              style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-card)" }}
            >
              <p className="font-semibold" style={{ color: "var(--text-heading)" }}>
                {user.display_name || "A student"}
              </p>
              <p className="mb-3 text-xs" style={{ color: "var(--text-muted)" }}>
                Blocked on {new Date(user.blocked_at).toLocaleDateString()}
              </p>
              <UserSafetyActions
                userId={user.user_id}
                name={user.display_name || "this student"}
                initiallyBlocked
                onChange={(blocked, message) => {
                  if (blocked) return;
                  setUsers((list) => list?.filter((u) => u.user_id !== user.user_id) ?? null);
                  setNotice(message);
                }}
              />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
