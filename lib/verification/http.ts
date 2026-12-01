import type { SupabaseClient } from "@supabase/supabase-js";
import {
  checkInstitutionEmail,
  domainRequirement,
  emailDomain,
  normalizeInstitution,
  type DomainRequirement,
} from "./institutions";
import { EmailNotConfiguredError, type Mailer } from "./mailer";
import {
  TOKEN_TTL_MS,
  createVerificationToken,
  hashVerificationToken,
  isWellFormedToken,
} from "./token";

/** Minimum gap between two verification emails for one account. */
export const RESEND_COOLDOWN_MS = 60 * 1000;
/** At most this many emails per account in a rolling 24-hour window. */
export const MAX_SENDS_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

export type VerificationRow = {
  user_id: string;
  verified_email: string | null;
  institution: string | null;
  verified_at: string | null;
  pending_email: string | null;
  pending_institution: string | null;
  token_expires_at: string | null;
  last_sent_at: string | null;
  send_count: number;
  send_window_started_at: string | null;
};

export type PendingWrite = {
  pending_email: string;
  pending_institution: string;
  token_hash: string;
  token_expires_at: string;
  last_sent_at: string;
  send_count: number;
  send_window_started_at: string;
};

export type ConfirmErrorCode =
  "VERIFICATION_TOKEN_INVALID" | "VERIFICATION_TOKEN_EXPIRED" | "VERIFICATION_EMAIL_IN_USE";

export class ConfirmError extends Error {
  constructor(public code: ConfirmErrorCode) {
    super(code);
  }
}

/** Storage boundary: the Supabase implementation is below, tests use a fake. */
export interface VerificationStore {
  profile(userId: string): Promise<{ university: string | null; full_name: string | null } | null>;
  get(userId: string): Promise<VerificationRow | null>;
  emailVerifiedByAnotherUser(email: string, userId: string): Promise<boolean>;
  savePending(userId: string, write: PendingWrite): Promise<void>;
  /** Drop an unsent token and restore the throttle counters. */
  clearPending(
    userId: string,
    restore: Pick<VerificationRow, "last_sent_at" | "send_count" | "send_window_started_at">
  ): Promise<void>;
  /** Consume a token; throws ConfirmError. */
  confirm(
    tokenHash: string
  ): Promise<{ institution: string; verified_email: string; verified_at: string }>;
}

export type VerificationStatus = {
  state: "verified" | "pending" | "unverified";
  university: string | null;
  requirement: DomainRequirement | null;
  verified: { email: string; domain: string; institution: string; verified_at: string } | null;
  /** Set when an earlier verification was for an institution the profile no longer names. */
  previous_institution: string | null;
  pending: { email: string; expires_at: string } | null;
  resend_available_at: string | null;
  /** The sign-in email, when it already satisfies the requirement. */
  suggested_email: string | null;
};

export function reply(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}

const unavailable = () =>
  reply(
    {
      error:
        "Student verification is unavailable. Ask your team administrator to apply the US-20 database migration and set SUPABASE_SERVICE_ROLE_KEY.",
      code: "VERIFICATION_UNAVAILABLE",
    },
    503
  );

/** Pure: derive what the student sees from their profile and verification row. */
export function buildStatus(
  university: string | null,
  row: VerificationRow | null,
  accountEmail: string | null | undefined,
  now: Date
): VerificationStatus {
  const hasUniversity = Boolean(normalizeInstitution(university));
  const verifiedForCurrent =
    row?.verified_at &&
    row.verified_email &&
    row.institution &&
    hasUniversity &&
    normalizeInstitution(row.institution) === normalizeInstitution(university);

  const pendingLive =
    row?.pending_email && row.token_expires_at && new Date(row.token_expires_at) > now;

  const cooldownEnds = row?.last_sent_at
    ? new Date(new Date(row.last_sent_at).getTime() + RESEND_COOLDOWN_MS)
    : null;

  const suggestion = accountEmail ? checkInstitutionEmail(accountEmail, university) : null;

  return {
    state: verifiedForCurrent ? "verified" : pendingLive ? "pending" : "unverified",
    university: hasUniversity ? university!.trim() : null,
    requirement: hasUniversity ? domainRequirement(university) : null,
    verified: verifiedForCurrent
      ? {
          email: row.verified_email!,
          domain: emailDomain(row.verified_email!),
          institution: row.institution!,
          verified_at: row.verified_at!,
        }
      : null,
    previous_institution:
      !verifiedForCurrent && row?.verified_at && row.institution ? row.institution : null,
    pending: pendingLive ? { email: row.pending_email!, expires_at: row.token_expires_at! } : null,
    resend_available_at: cooldownEnds && cooldownEnds > now ? cooldownEnds.toISOString() : null,
    suggested_email: suggestion?.ok ? suggestion.email : null,
  };
}

export type Viewer = { id: string; email?: string | null } | null;

/** GET /api/v1/verification */
export async function getVerificationStatus(
  viewer: Viewer,
  store: VerificationStore,
  now = new Date()
) {
  if (!viewer) return reply({ error: "Sign in to view your verification status." }, 401);
  try {
    const [profile, row] = await Promise.all([store.profile(viewer.id), store.get(viewer.id)]);
    return reply({ status: buildStatus(profile?.university ?? null, row, viewer.email, now) });
  } catch {
    return unavailable();
  }
}

/**
 * POST /api/v1/verification  { email }
 * AC1: a valid institutional email gets a single-use link.
 * AC3: an address outside the institution's domains is rejected; nothing is stored.
 */
export async function requestVerification(
  viewer: Viewer,
  request: Request,
  deps: { store: VerificationStore; mailer: Mailer; baseUrl: string; now?: Date }
) {
  if (!viewer) return reply({ error: "Sign in to verify your student email." }, 401);
  const now = deps.now ?? new Date();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 400);
  }
  const rawEmail =
    body && typeof body === "object" ? (body as Record<string, unknown>).email : undefined;

  try {
    const [profile, row] = await Promise.all([
      deps.store.profile(viewer.id),
      deps.store.get(viewer.id),
    ]);
    const university = profile?.university ?? null;

    const check = checkInstitutionEmail(rawEmail, university);
    if (!check.ok)
      return reply(
        { error: check.message, code: check.code },
        check.code === "UNIVERSITY_REQUIRED" ? 409 : 422
      );

    const current = buildStatus(university, row, viewer.email, now);
    if (current.state === "verified" && current.verified?.email === check.email)
      return reply(
        {
          error: "This email is already verified for your profile.",
          code: "ALREADY_VERIFIED",
          status: current,
        },
        409
      );

    if (current.resend_available_at)
      return reply(
        {
          error: "A verification email was just sent. Wait a minute before requesting another.",
          code: "RATE_LIMITED",
          retry_at: current.resend_available_at,
        },
        429
      );

    const windowStart = row?.send_window_started_at ? new Date(row.send_window_started_at) : null;
    const windowOpen = windowStart && now.getTime() - windowStart.getTime() < DAY_MS;
    const sentInWindow = windowOpen ? (row?.send_count ?? 0) : 0;
    if (sentInWindow >= MAX_SENDS_PER_DAY)
      return reply(
        {
          error: "You've reached today's limit of verification emails. Try again tomorrow.",
          code: "DAILY_LIMIT",
          retry_at: new Date(windowStart!.getTime() + DAY_MS).toISOString(),
        },
        429
      );

    if (await deps.store.emailVerifiedByAnotherUser(check.email, viewer.id))
      return reply(
        {
          error: "This institutional email already verifies another PartnerMatcher account.",
          code: "EMAIL_IN_USE",
        },
        409
      );

    const { token, hash } = createVerificationToken();
    const expiresAt = new Date(now.getTime() + TOKEN_TTL_MS);
    await deps.store.savePending(viewer.id, {
      pending_email: check.email,
      pending_institution: university!.trim(),
      token_hash: hash,
      token_expires_at: expiresAt.toISOString(),
      last_sent_at: now.toISOString(),
      send_count: sentInWindow + 1,
      send_window_started_at: (windowOpen ? windowStart! : now).toISOString(),
    });

    const link = `${deps.baseUrl.replace(/\/+$/, "")}/verify-student?token=${encodeURIComponent(token)}`;
    let delivery: "smtp" | "console";
    try {
      delivery = await deps.mailer.send({
        to: check.email,
        link,
        studentName: profile?.full_name ?? "",
        institution:
          check.requirement.kind === "institution"
            ? check.requirement.institution
            : university!.trim(),
        expiresInMinutes: Math.round(TOKEN_TTL_MS / 60000),
      });
    } catch (error) {
      // The link never reached the student: invalidate it and give the attempt back.
      await deps.store
        .clearPending(viewer.id, {
          last_sent_at: row?.last_sent_at ?? null,
          send_count: row?.send_count ?? 0,
          send_window_started_at: row?.send_window_started_at ?? null,
        })
        .catch(() => undefined);
      if (error instanceof EmailNotConfiguredError)
        return reply(
          {
            error: "Verification emails are not set up on this server yet. Please try again later.",
            code: "EMAIL_NOT_CONFIGURED",
          },
          503
        );
      return reply(
        {
          error: "We couldn't send the verification email. Check the address and try again.",
          code: "EMAIL_SEND_FAILED",
        },
        502
      );
    }

    const status = buildStatus(
      university,
      {
        user_id: viewer.id,
        verified_email: row?.verified_email ?? null,
        institution: row?.institution ?? null,
        verified_at: row?.verified_at ?? null,
        pending_email: check.email,
        pending_institution: university!.trim(),
        token_expires_at: expiresAt.toISOString(),
        last_sent_at: now.toISOString(),
        send_count: sentInWindow + 1,
        send_window_started_at: (windowOpen ? windowStart! : now).toISOString(),
      },
      viewer.email,
      now
    );
    return reply(
      {
        message:
          delivery === "smtp"
            ? `We sent a verification link to ${check.email}. It expires in 60 minutes.`
            : `SMTP isn't configured, so the verification link for ${check.email} was printed to the server log (development only).`,
        delivery,
        status,
      },
      202
    );
  } catch {
    return unavailable();
  }
}

/** POST /api/v1/verification/confirm  { token }  — AC2. */
export async function confirmVerification(request: Request, deps: { store: VerificationStore }) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reply({ error: "Invalid JSON body.", code: "INVALID_JSON" }, 400);
  }
  const token =
    body && typeof body === "object" ? (body as Record<string, unknown>).token : undefined;
  if (!isWellFormedToken(token))
    return reply(
      { error: "This verification link is invalid.", code: "VERIFICATION_TOKEN_INVALID" },
      400
    );

  try {
    const result = await deps.store.confirm(hashVerificationToken(token));
    return reply({
      message: `Your student email is verified for ${result.institution}.`,
      verified: {
        email: result.verified_email,
        domain: emailDomain(result.verified_email),
        institution: result.institution,
        verified_at: result.verified_at,
      },
    });
  } catch (error) {
    if (!(error instanceof ConfirmError)) return unavailable();
    const outcome = {
      VERIFICATION_TOKEN_INVALID: [
        "This verification link is invalid or has already been used. Request a new one from your profile.",
        400,
      ],
      VERIFICATION_TOKEN_EXPIRED: [
        "This verification link has expired. Request a new one from your profile.",
        410,
      ],
      VERIFICATION_EMAIL_IN_USE: [
        "This institutional email already verifies another PartnerMatcher account.",
        409,
      ],
    } as const;
    const [message, status] = outcome[error.code];
    return reply({ error: message, code: error.code }, status);
  }
}

// ── Supabase implementation (service-role client, server only) ──────────────

const rowColumns =
  "user_id,verified_email,institution,verified_at,pending_email,pending_institution,token_expires_at,last_sent_at,send_count,send_window_started_at";

export function supabaseVerificationStore(admin: SupabaseClient): VerificationStore {
  return {
    async profile(userId) {
      const { data, error } = await admin
        .from("profiles")
        .select("university,full_name")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    async get(userId) {
      const { data, error } = await admin
        .from("student_verifications")
        .select(rowColumns)
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      return data as VerificationRow | null;
    },
    async emailVerifiedByAnotherUser(email, userId) {
      const { data, error } = await admin
        .from("student_verifications")
        .select("user_id")
        .ilike("verified_email", email.replace(/[\\%_]/g, "\\$&"))
        .not("verified_at", "is", null)
        .neq("user_id", userId)
        .limit(1);
      if (error) throw error;
      return (data ?? []).length > 0;
    },
    async savePending(userId, write) {
      const { error } = await admin
        .from("student_verifications")
        .upsert({ user_id: userId, ...write }, { onConflict: "user_id" });
      if (error) throw error;
    },
    async clearPending(userId, restore) {
      const { error } = await admin
        .from("student_verifications")
        .update({
          pending_email: null,
          pending_institution: null,
          token_hash: null,
          token_expires_at: null,
          ...restore,
        })
        .eq("user_id", userId);
      if (error) throw error;
    },
    async confirm(tokenHash) {
      const { data, error } = await admin.rpc("confirm_student_verification", {
        p_token_hash: tokenHash,
      });
      if (error) {
        const text = `${error.message} ${error.code ?? ""}`;
        if (text.includes("VERIFICATION_TOKEN_EXPIRED"))
          throw new ConfirmError("VERIFICATION_TOKEN_EXPIRED");
        if (text.includes("VERIFICATION_TOKEN_INVALID"))
          throw new ConfirmError("VERIFICATION_TOKEN_INVALID");
        if (text.includes("VERIFICATION_EMAIL_IN_USE") || error.code === "23505")
          throw new ConfirmError("VERIFICATION_EMAIL_IN_USE");
        throw error;
      }
      return data as { institution: string; verified_email: string; verified_at: string };
    },
  };
}

/**
 * The signed-in student's own status, read through RLS with the session
 * client (only the columns granted to `authenticated`). `null` means the
 * feature isn't available, e.g. the migration hasn't been applied yet.
 */
export async function loadOwnVerificationStatus(
  db: SupabaseClient,
  user: { id: string; email?: string | null },
  university: string | null,
  now: Date = new Date()
): Promise<VerificationStatus | null> {
  try {
    const { data, error } = await db
      .from("student_verifications")
      .select(
        "user_id,verified_email,institution,verified_at,pending_email,pending_institution,token_expires_at,last_sent_at"
      )
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) return null;
    const row: VerificationRow | null = data
      ? {
          ...(data as Omit<VerificationRow, "send_count" | "send_window_started_at">),
          send_count: 0,
          send_window_started_at: null,
        }
      : null;
    return buildStatus(university, row, user.email, now);
  } catch {
    return null;
  }
}

/**
 * Badge lookup for other students: user_id → verified email domain.
 * Optional by design — returns an empty map if the migration isn't applied.
 */
export async function fetchVerifiedStudents(
  db: SupabaseClient,
  userIds: string[]
): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)].filter(Boolean).slice(0, 1000);
  if (!ids.length) return new Map();
  try {
    const { data, error } = await db.rpc("verified_students", { p_user_ids: ids });
    if (error || !Array.isArray(data)) return new Map();
    return new Map(
      data
        .filter(
          (row): row is { user_id: string; email_domain: string } =>
            !!row &&
            typeof row === "object" &&
            typeof (row as { user_id?: unknown }).user_id === "string" &&
            typeof (row as { email_domain?: unknown }).email_domain === "string"
        )
        .map((row) => [row.user_id, row.email_domain])
    );
  } catch {
    return new Map();
  }
}

/** Base URL for emailed links: APP_URL when set (recommended in production). */
export function appBaseUrl(request: Request, env: NodeJS.ProcessEnv = process.env) {
  const configured = env.APP_URL?.trim();
  return configured || new URL(request.url).origin;
}
