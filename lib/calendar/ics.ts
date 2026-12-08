/**
 * US-31 — iCalendar (.ics) builder.
 *
 * Produces a single VEVENT block that is compatible with Apple Calendar,
 * Google Calendar, Outlook, and any other RFC 5545-compliant application.
 *
 * Key design choices:
 * - The UID is deterministic: `<sessionId>@partnermatcher`. This is what
 *   satisfies AC 4 — importing the file a second time replaces the existing
 *   event rather than creating a duplicate, because calendar apps key on UID.
 * - STATUS:CANCELLED turns an existing imported event grey / crossed-out in
 *   most calendar apps (AC 3). The file is still a valid, importable event.
 * - Timestamps are formatted in UTC ("Z" suffix) as required by RFC 5545.
 * - Lines longer than 75 octets are folded at exactly 75 characters with
 *   CRLF + single SPACE per RFC 5545 §3.1 to pass strict validators.
 */

export type IcsEvent = {
  /** The session's database ID — drives the deterministic UID. */
  sessionId: string;
  title: string;
  description: string;
  /** ISO-8601 string. */
  startAt: string;
  /** ISO-8601 string. */
  endAt: string;
  /** Used to stamp DTSTAMP and LAST-MODIFIED (defaults to now). */
  lastModifiedAt?: string;
  /** If set, included as LOCATION. */
  location?: string;
  /** If true the event is emitted with STATUS:CANCELLED (AC 3). */
  cancelled?: boolean;
};

/** Format an ISO string as a UTC iCalendar datetime (YYYYMMDDTHHMMSSZ). */
export function icsDate(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

/** Escape text property values per RFC 5545 §3.3.11. */
function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

/**
 * Fold a line to 75-octet chunks (RFC 5545 §3.1).
 * Uses character-based folding which is correct for ASCII-heavy content.
 */
function foldLine(line: string): string {
  if (line.length <= 75) return line;
  const chunks: string[] = [];
  chunks.push(line.slice(0, 75));
  let offset = 75;
  while (offset < line.length) {
    chunks.push(" " + line.slice(offset, offset + 74));
    offset += 74;
  }
  return chunks.join("\r\n");
}

/** Build a complete .ics file string for a single study session. */
export function buildIcs(event: IcsEvent): string {
  const uid = `${event.sessionId}@partnermatcher`;
  const now = icsDate(event.lastModifiedAt ?? new Date().toISOString());
  const dtStart = icsDate(event.startAt);
  const dtEnd = icsDate(event.endAt);

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//PartnerMatcher//Study Sessions//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${now}`,
    `LAST-MODIFIED:${now}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeText(event.title)}`,
    `DESCRIPTION:${escapeText(event.description)}`,
  ];

  if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
  if (event.cancelled) lines.push("STATUS:CANCELLED");

  lines.push("END:VEVENT", "END:VCALENDAR");

  return lines.map(foldLine).join("\r\n") + "\r\n";
}
