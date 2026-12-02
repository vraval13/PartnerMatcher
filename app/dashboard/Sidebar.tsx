"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { useTheme } from "@/app/components/ThemeProvider";
import { useUnreadMessages } from "@/app/messages/useUnreadMessages";

function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };

  switch (name) {
    case "home":
      return (
        <svg {...common}>
          <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
          <polyline points="9 22 9 12 15 12 15 22" />
        </svg>
      );
    case "book":
      return (
        <svg {...common}>
          <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 1 4 17.5v-12Z" />
          <path d="M4 17.5A2.5 2.5 0 0 1 6.5 15H20M8 7h7" />
        </svg>
      );
    case "users":
      return (
        <svg {...common}>
          <path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
          <circle cx="10" cy="7" r="4" />
          <path d="M20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case "inbox":
      return (
        <svg {...common}>
          <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
          <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
        </svg>
      );
    case "bell":
      return (
        <svg {...common}>
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
      );
    case "chat":
      return (
        <svg {...common}>
          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
        </svg>
      );
    case "sparkles":
      return (
        <svg {...common}>
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
          <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" />
        </svg>
      );
    case "clock":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case "settings":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M12 1v6m0 6v6M4.22 4.22l4.24 4.24m5.08 5.08l4.24 4.24M1 12h6m6 0h6M4.22 19.78l4.24-4.24m5.08-5.08l4.24-4.24" />
        </svg>
      );
    case "logout":
      return (
        <svg {...common}>
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <polyline points="16 17 21 12 16 7" />
          <line x1="21" y1="12" x2="9" y2="12" />
        </svg>
      );
    case "menu":
      return (
        <svg {...common}>
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      );
    case "group":
      return (
        <svg {...common}>
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case "close":
      return (
        <svg {...common}>
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      );
    case "sun":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 3v2M12 19v2M4.22 4.22l1.42 1.42m11.3 11.3 1.42 1.42M3 12h2m16 0h2M4.22 19.78l1.42-1.42m11.3-11.3 1.42-1.42" />
        </svg>
      );
    case "moon":
      return (
        <svg {...common}>
          <path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6.5 6.5 0 0 0 8.268 8.268c.344-.215.825-.003.803.401" />
        </svg>
      );
    default:
      return null;
  }
}

function Logo() {
  return (
    <svg
      width="26"
      height="22"
      viewBox="0 0 26 22"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M1 17C1 9.268 6.373 3 13 3C19.627 3 25 9.268 25 17"
        stroke="var(--brand)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M5 17C5 11.477 8.582 7 13 7C17.418 7 21 11.477 21 17"
        stroke="var(--brand)"
        strokeWidth="2.5"
        strokeLinecap="round"
        opacity="0.65"
      />
      <path
        d="M9 17C9 13.686 10.791 11 13 11C15.209 11 17 13.686 17 17"
        stroke="var(--brand)"
        strokeWidth="2.5"
        strokeLinecap="round"
        opacity="0.35"
      />
    </svg>
  );
}

/**
 * App navigation. On large screens it is a fixed 16rem column (pages offset
 * their content with `lg:ml-64`); below that it becomes a top bar with a
 * menu button that slides the same sidebar in as a drawer.
 */
export function Sidebar({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const pathname = usePathname();
  const { theme, toggle } = useTheme();
  const unread = useUnreadMessages(user.id, pathname);
  const [open, setOpen] = useState(false);

  // While the drawer is open: Escape closes it and the page behind can't scroll.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const navigationItems = [
    { label: "Dashboard", href: "/dashboard", icon: "home" },
    { label: "Study Partners", href: "/partners", icon: "users" },
    { label: "Availability", href: "/availability", icon: "clock" },
    { label: "Requests", href: "/requests", icon: "inbox" },
    { label: "Notifications", href: "/notifications", icon: "bell" },
    { label: "Study Sessions", href: "/sessions", icon: "clock" },
    { label: "Study Groups", href: "/groups", icon: "group" },
    { label: "Messages", href: "/messages", icon: "chat" },
    { label: "Study Buddy", href: "/assistant", icon: "sparkles" },
    { label: "My Courses", href: "/profile/courses", icon: "book" },
  ];

  const isActive = (href: string) => pathname === href || pathname.startsWith(href + "/");

  const displayName = String(
    user.user_metadata?.full_name ??
      user.user_metadata?.name ??
      user.email?.split("@")[0] ??
      "Student"
  );

  const initials = displayName
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);

  const current = [...navigationItems, { label: "Profile", href: "/profile" }].find((item) =>
    isActive(item.href)
  );
  const close = () => setOpen(false);

  return (
    <>
      {/* ── Mobile top bar (below lg) ── */}
      <header
        className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b px-3 backdrop-blur lg:hidden"
        style={{
          backgroundColor: "color-mix(in srgb, var(--bg-card) 92%, transparent)",
          borderColor: "var(--border-card)",
        }}
      >
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          aria-expanded={open}
          aria-controls="app-sidebar"
          className="relative flex h-10 w-10 items-center justify-center rounded-xl"
          style={{ color: "var(--text-heading)" }}
        >
          <Icon name="menu" size={22} />
          {unread > 0 && (
            <span
              className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: "var(--brand)" }}
              aria-hidden="true"
            />
          )}
        </button>
        <Link href="/dashboard" className="flex min-w-0 items-center gap-2">
          <Logo />
          <span
            className="truncate text-[15px] font-semibold"
            style={{ color: "var(--text-heading)" }}
          >
            {current?.label ?? "PartnerMatcher"}
          </span>
        </Link>
        <Link
          href="/profile"
          aria-label="View profile"
          className="ml-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-bold"
          style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand-strong)" }}
        >
          {initials}
        </Link>
      </header>

      {/* Backdrop behind the open drawer (mobile only) */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/40 lg:hidden"
          onClick={close}
          aria-hidden="true"
        />
      )}

      <aside
        id="app-sidebar"
        className={`fixed left-0 top-0 z-50 flex h-dvh w-72 max-w-[85vw] flex-col border-r transition-transform duration-200 lg:z-20 lg:w-64 lg:translate-x-0 ${
          open ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        }`}
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border-card)",
        }}
      >
        {/* ── Top: Logo + Nav ── */}
        <div className="flex-1 overflow-y-auto px-4 py-6">
          <div className="mb-8 flex items-center justify-between">
            {/* Logo */}
            <Link href="/" className="ml-1 flex flex-shrink-0 items-center gap-2.5">
              <Logo />
              <span
                className="text-[16px] font-bold tracking-tight"
                style={{ color: "var(--text-heading)" }}
              >
                Partner<span style={{ color: "var(--brand)" }}>Matcher</span>
              </span>
            </Link>
            <button
              type="button"
              onClick={close}
              aria-label="Close menu"
              className="flex h-9 w-9 items-center justify-center rounded-xl lg:hidden"
              style={{ color: "var(--text-muted)" }}
            >
              <Icon name="close" size={20} />
            </button>
          </div>

          {/* Navigation */}
          <nav className="space-y-1">
            {navigationItems.map((item) => {
              const active = isActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={close}
                  className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors"
                  style={{
                    backgroundColor: active ? "var(--bg-hover)" : "transparent",
                    color: active ? "var(--text-heading)" : "var(--text-muted)",
                  }}
                >
                  <Icon name={item.icon} size={18} />
                  <span className="flex-1">{item.label}</span>
                  {item.href === "/messages" && unread > 0 && (
                    <span
                      className="min-w-[20px] rounded-full px-1.5 py-0.5 text-center text-[11px] font-bold leading-none"
                      style={{ backgroundColor: "var(--brand)", color: "var(--brand-fg)" }}
                      aria-label={`${unread} unread message${unread === 1 ? "" : "s"}`}
                    >
                      {unread > 99 ? "99+" : unread}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* ── Bottom: Profile · Theme · Sign out ── */}
        <div
          className="shrink-0 border-t px-4 py-4 space-y-1"
          style={{ borderColor: "var(--border-card)" }}
        >
          {/* Profile row */}
          <Link
            href="/profile"
            onClick={close}
            className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors"
            style={{
              backgroundColor: isActive("/profile") ? "var(--bg-hover)" : "transparent",
              color: isActive("/profile") ? "var(--text-heading)" : "var(--text-muted)",
            }}
          >
            <div
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold"
              style={{ backgroundColor: "var(--brand-soft-bg)", color: "var(--brand-strong)" }}
            >
              {initials}
            </div>
            <div className="min-w-0">
              <p
                className="truncate text-sm font-semibold leading-tight"
                style={{ color: "var(--text-heading)" }}
              >
                {displayName}
              </p>
              <p
                className="truncate text-xs leading-tight mt-0.5"
                style={{ color: "var(--text-muted)" }}
              >
                View profile
              </p>
            </div>
          </Link>

          {/* Theme toggle */}
          <button
            onClick={toggle}
            aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors"
            style={{ color: "var(--text-muted)" }}
          >
            <Icon name={theme === "light" ? "moon" : "sun"} size={18} />
            {theme === "light" ? "Dark mode" : "Light mode"}
          </button>

          {/* Sign out */}
          <button
            onClick={onSignOut}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors"
            style={{ color: "var(--text-muted)" }}
          >
            <Icon name="logout" size={18} />
            Sign out
          </button>
        </div>
      </aside>
    </>
  );
}
