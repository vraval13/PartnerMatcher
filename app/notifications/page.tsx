"use client";

import { useEffect, useState } from "react";

type Notification = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  metadata: {
    connection_id?: string;
    actor_id?: string;
    event?: string;
  } | null;
  is_read: boolean;
  created_at: string;
};

async function fetchNotifications(): Promise<Notification[]> {
  const response = await fetch("/api/v1/notifications");
  const result = await response.json();

  if (!response.ok) {
    throw new Error(result.error || "Could not load notifications.");
  }

  return result.notifications ?? [];
}

export default function NotificationsPage() {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function loadNotifications() {
    setLoading(true);
    setError("");

    try {
      const data = await fetchNotifications();
      setNotifications(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  async function markAsRead(id: string) {
    const response = await fetch(`/api/v1/notifications/${id}`, {
      method: "PATCH",
    });

    if (response.ok) {
      setNotifications((current) =>
        current.map((item) =>
          item.id === id ? { ...item, is_read: true } : item
        )
      );
    }
  }

  useEffect(() => {
    let active = true;

    fetchNotifications()
      .then((data) => {
        if (active) {
          setNotifications(data);
        }
      })
      .catch((err) => {
        if (active) {
          setError(
            err instanceof Error ? err.message : "Something went wrong."
          );
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <main
      className="min-h-screen p-6 md:p-10"
      style={{ background: "var(--bg-page)" }}
    >
      <div className="mx-auto max-w-3xl">
        <div className="mb-8">
          <h1
            className="text-3xl font-bold"
            style={{ color: "var(--text-heading)" }}
          >
            Notifications
          </h1>

          <p
            className="mt-2"
            style={{ color: "var(--text-muted)" }}
          >
            Stay updated on your study connection requests.
          </p>
        </div>

        {loading ? (
          <p style={{ color: "var(--text-muted)" }}>
            Loading notifications...
          </p>
        ) : error ? (
          <div
            className="rounded-xl border p-5"
            style={{ borderColor: "var(--border-card)" }}
          >
            <p style={{ color: "var(--text-heading)" }}>{error}</p>

            <button
              onClick={loadNotifications}
              className="mt-3 font-semibold"
              style={{ color: "var(--brand)" }}
            >
              Try again
            </button>
          </div>
        ) : notifications.length === 0 ? (
          <div
            className="rounded-xl border p-8 text-center"
            style={{
              background: "var(--bg-card)",
              borderColor: "var(--border-card)",
            }}
          >
            <h2
              className="text-lg font-semibold"
              style={{ color: "var(--text-heading)" }}
            >
              You&apos;re all caught up!
            </h2>

            <p
              className="mt-2"
              style={{ color: "var(--text-muted)" }}
            >
              New connection activity will appear here.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {notifications.map((notification) => (
              <article
                key={notification.id}
                className="flex items-start justify-between gap-4 rounded-xl border p-5"
                style={{
                  background: "var(--bg-card)",
                  borderColor: "var(--border-card)",
                  opacity: notification.is_read ? 0.75 : 1,
                }}
              >
                <div>
                  <div className="flex items-center gap-2">
                    <h2
                      className="font-semibold"
                      style={{ color: "var(--text-heading)" }}
                    >
                      {notification.title}
                    </h2>

                    {!notification.is_read && (
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ background: "var(--brand)" }}
                      />
                    )}
                  </div>

                  <p
                    className="mt-1"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {notification.body ?? ""}
                  </p>

                  <p
                    className="mt-2 text-xs"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {new Date(notification.created_at).toLocaleString()}
                  </p>
                </div>

                {!notification.is_read && (
                  <button
                    onClick={() => markAsRead(notification.id)}
                    className="shrink-0 text-sm font-semibold"
                    style={{ color: "var(--brand)" }}
                  >
                    Mark as read
                  </button>
                )}
              </article>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}