/**
 * US-30 — Block and report a user.
 *
 *   GET    /api/v1/blocks                 → listBlockedUsers
 *   POST   /api/v1/blocks                 → blockUser        { user_id }
 *   DELETE /api/v1/blocks/[userId]        → unblockUser
 *   POST   /api/v1/reports                → submitReport     { user_id, reason, description? }
 *   GET    /api/v1/admin/reports          → listReports      ?status=open
 *   PATCH  /api/v1/admin/reports/[id]     → resolveReport    { status }
 *
 * Every rule is enforced by the database (migration
 * 20261208000000_us30_block_report.sql); these handlers validate input and
 * turn database errors into clear messages. Administrator routes answer 404 to
 * everyone else.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createRateLimiter } from "../matching/topic-tags";
import {
  MAX_REPORT_DESCRIPTION,
  REPORT_REASONS,
  type AdminReport,
  type BlockedUser,
} from "./shared";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function reply(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function userId(db: SupabaseClient) {
  const { data, error } = await db.auth.getUser();
  return !error && data.user ? data.user.id : null;
}

async function readObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const invalid = (field: string, message: string) =>
  reply({ error: message, code: "INVALID_INPUT", field_errors: [{ field, message }] }, 422);

const KNOWN_ERRORS: Record<string, [number, string]> = {
  CANNOT_TARGET_SELF: [422, "You can't block or report yourself."],
  USER_NOT_FOUND: [404, "That student no longer exists."],
  REPORT_NOT_FOUND: [404, "Report not found."],
  NOT_ADMIN: [404, "Not found."],
};

function failure(error: unknown, fallback: string): Response {
  const code = (error as { message?: string } | null)?.message ?? "";
  const known = KNOWN_ERRORS[code];
  if (known) return reply({ error: known[1], code }, known[0]);
  // Never expose database details.
  return reply({ error: fallback }, 503);
}

// ── blocks ───────────────────────────────────────────────────────────────────

export async function listBlockedUsers(db: SupabaseClient): Promise<Response> {
  const fallback = "Unable to load your blocked users. Please try again later.";
  try {
    if (!(await userId(db))) return reply({ error: "Sign in to view blocked users." }, 401);
    const { data, error } = await db.rpc("list_blocked_users");
    if (error) throw error;
    const blocked = (data ?? []) as BlockedUser[];
    if (!blocked.length) return reply({ blocked });

    // Use the same signed-in client so the profile lookup respects existing access rules.
    const { data: profiles } = await db
      .from("profiles")
      .select("user_id,full_name,university,major")
      .in(
        "user_id",
        blocked.map((user) => user.user_id)
      );
    const profilesByUser = new Map(
      (profiles ?? []).map(({ user_id, full_name, university, major }) => [
        user_id,
        { full_name, university, major },
      ])
    );
    return reply({
      blocked: blocked.map((user) => ({ ...user, profile: profilesByUser.get(user.user_id) })),
    });
  } catch (error) {
    return failure(error, fallback);
  }
}

export async function blockUser(db: SupabaseClient, request: Request): Promise<Response> {
  try {
    const me = await userId(db);
    if (!me) return reply({ error: "Sign in to block a user." }, 401);
    const body = await readObject(request);
    const target = body?.user_id;
    if (typeof target !== "string" || !UUID.test(target))
      return invalid("user_id", "A valid user_id is required.");
    if (target === me) return failure({ message: "CANNOT_TARGET_SELF" }, "");

    const { data, error } = await db.rpc("block_user", { p_user_id: target });
    if (error) throw error;
    const already = (data as { already_blocked?: boolean } | null)?.already_blocked === true;
    return reply(
      {
        blocked: true,
        message: already
          ? "You have already blocked this student."
          : "Blocked. They can no longer send you requests or messages.",
      },
      already ? 200 : 201
    );
  } catch (error) {
    return failure(error, "Unable to block this student. Please try again.");
  }
}

export async function unblockUser(db: SupabaseClient, target: string): Promise<Response> {
  try {
    const me = await userId(db);
    if (!me) return reply({ error: "Sign in to unblock a user." }, 401);
    const missing = () => reply({ error: "This student isn't blocked.", code: "NOT_BLOCKED" }, 404);
    if (!UUID.test(target)) return missing();

    const { data, error } = await db
      .from("user_blocks")
      .delete()
      .eq("blocker_id", me)
      .eq("blocked_id", target)
      .select("blocked_id");
    if (error) throw error;
    if (!data?.length) return missing();
    return reply({ blocked: false, message: "Unblocked. Normal permissions apply again." });
  } catch (error) {
    return failure(error, "Unable to unblock this student. Please try again.");
  }
}

// ── reports ──────────────────────────────────────────────────────────────────

const reportLimiter = createRateLimiter(5, 60_000);

export async function submitReport(
  db: SupabaseClient,
  request: Request,
  allow: (key: string) => boolean = reportLimiter
): Promise<Response> {
  try {
    const me = await userId(db);
    if (!me) return reply({ error: "Sign in to report a user." }, 401);
    const body = await readObject(request);
    if (!body) return invalid("body", "A request object is required.");

    const target = body.user_id;
    if (typeof target !== "string" || !UUID.test(target))
      return invalid("user_id", "A valid user_id is required.");
    if (target === me) return failure({ message: "CANNOT_TARGET_SELF" }, "");
    const reason = REPORT_REASONS.find((r) => r.value === body.reason)?.value;
    if (!reason) return invalid("reason", "Choose a reason for the report.");
    if (body.description != null && typeof body.description !== "string")
      return invalid("description", "The description must be text.");
    const description = (body.description ?? "").trim();
    if (description.length > MAX_REPORT_DESCRIPTION)
      return invalid(
        "description",
        `The description can be up to ${MAX_REPORT_DESCRIPTION} characters.`
      );
    if (!allow(me))
      return reply(
        { error: "Too many reports. Wait a minute and try again.", code: "RATE_LIMITED" },
        429
      );

    const { data, error } = await db.rpc("submit_user_report", {
      p_user_id: target,
      p_reason: reason,
      p_description: description || null,
    });
    if (error) throw error;
    const duplicate = (data as { duplicate?: boolean } | null)?.duplicate === true;
    // The report itself is never echoed back.
    return reply(
      {
        recorded: true,
        duplicate,
        message: duplicate
          ? "You already have an open report about this student. We added your new details to it."
          : "Report submitted. An administrator will review it.",
      },
      duplicate ? 200 : 201
    );
  } catch (error) {
    return failure(error, "Unable to submit your report. Please try again.");
  }
}

// ── administration ───────────────────────────────────────────────────────────

const STATUSES = ["open", "reviewed", "dismissed"];

export async function listReports(db: SupabaseClient, url: URL): Promise<Response> {
  try {
    if (!(await userId(db))) return reply({ error: "Sign in to continue." }, 401);
    const status = url.searchParams.get("status");
    if (status !== null && !STATUSES.includes(status))
      return invalid("status", "status must be open, reviewed or dismissed.");
    const { data, error } = await db.rpc("admin_list_reports", { p_status: status });
    if (error) throw error;
    return reply({ reports: (data ?? []) as AdminReport[] });
  } catch (error) {
    return failure(error, "Unable to load reports. Please try again later.");
  }
}

export async function resolveReport(
  db: SupabaseClient,
  reportId: string,
  request: Request
): Promise<Response> {
  try {
    if (!(await userId(db))) return reply({ error: "Sign in to continue." }, 401);
    if (!UUID.test(reportId)) return failure({ message: "REPORT_NOT_FOUND" }, "");
    const status = (await readObject(request))?.status;
    if (status !== "reviewed" && status !== "dismissed")
      return invalid("status", "status must be reviewed or dismissed.");
    const { error } = await db.rpc("admin_resolve_report", {
      p_report_id: reportId,
      p_status: status,
    });
    if (error) throw error;
    return reply({ id: reportId, status });
  } catch (error) {
    return failure(error, "Unable to update the report. Please try again.");
  }
}
