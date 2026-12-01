/**
 * US-20 — "Verified student" badge shown next to a student's name wherever
 * other students decide who to study with. Renders nothing when `domain` is
 * missing, so callers can pass the lookup result straight through.
 */
export function VerifiedBadge({
  domain,
  compact = false,
  className = "",
}: {
  domain: string | null | undefined;
  compact?: boolean;
  className?: string;
}) {
  if (!domain) return null;
  const label = `Verified student · ${domain}`;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border font-semibold ${
        compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs"
      } ${className}`}
      style={{
        backgroundColor: "var(--brand-soft-bg)",
        borderColor: "var(--brand-soft-border)",
        color: "var(--brand)",
      }}
      title={`Verified with an institutional email at ${domain}`}
      aria-label={label}
    >
      <svg
        width={compact ? 11 : 13}
        height={compact ? 11 : 13}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        <path d="m9 12 2 2 4-4" />
      </svg>
      {compact ? "Verified" : label}
    </span>
  );
}
