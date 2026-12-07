import nodemailer from "nodemailer";

/**
 * US-20 verification email over SMTP.
 *
 * Uses the same SMTP provider you configure for Supabase Auth
 * (Dashboard → Authentication → Emails → SMTP Settings), but the credentials
 * live in server-only environment variables:
 *
 *   SMTP_HOST, SMTP_PORT (587 or 465), SMTP_USER, SMTP_PASS,
 *   SMTP_FROM ("PartnerMatcher <no-reply@your-domain>"), optional SMTP_SECURE
 *
 * Never prefix these with NEXT_PUBLIC_.
 */

export type VerificationEmail = {
  to: string;
  link: string;
  studentName: string;
  institution: string;
  expiresInMinutes: number;
};

export type Mailer = {
  /** "smtp" when a real email was sent; "console" when only logged (development). */
  send(message: VerificationEmail): Promise<"smtp" | "console">;
};

export class EmailNotConfiguredError extends Error {
  constructor() {
    super("Email delivery is not configured on this server.");
  }
}

type SmtpEnv = {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
};

export function smtpConfig(env: NodeJS.ProcessEnv = process.env): SmtpEnv | null {
  const host = env.SMTP_HOST?.trim();
  const from = env.SMTP_FROM?.trim();
  if (!host || !from) return null;
  const port = Number(env.SMTP_PORT ?? 587) || 587;
  return {
    host,
    port,
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === "true" : port === 465,
    user: env.SMTP_USER?.trim() || undefined,
    pass: env.SMTP_PASS || undefined,
    from,
  };
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function renderVerificationEmail(message: VerificationEmail) {
  const name = message.studentName.trim() || "there";
  const subject = "Verify your student email for PartnerMatcher";
  const text = [
    `Hi ${name},`,
    "",
    `Confirm that this address belongs to you to get the "Verified student" badge for ${message.institution} on PartnerMatcher:`,
    "",
    message.link,
    "",
    `The link expires in ${message.expiresInMinutes} minutes and can be used once.`,
    "If you didn't request this, you can ignore this email — nothing will change.",
  ].join("\n");

  const link = escapeHtml(message.link);
  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f5f4f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e5e7eb;border-radius:16px">
        <tr><td style="padding:32px">
          <p style="margin:0 0 4px;font-size:13px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#0d9488">PartnerMatcher</p>
          <h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">Verify your student email</h1>
          <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#334155">Hi ${escapeHtml(name)},</p>
          <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#334155">Confirm that this address belongs to you to get the <strong>Verified student</strong> badge for <strong>${escapeHtml(message.institution)}</strong>. Other students will see the badge next to your name.</p>
          <p style="margin:0 0 24px"><a href="${link}" style="display:inline-block;background:#0d9488;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:10px">Verify my student email</a></p>
          <p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#64748b">This link expires in ${message.expiresInMinutes} minutes and can be used once. If the button doesn't work, paste this address into your browser:</p>
          <p style="margin:0 0 24px;font-size:12px;line-height:1.5;word-break:break-all;color:#0d9488">${link}</p>
          <p style="margin:0;font-size:13px;line-height:1.6;color:#64748b">If you didn't request this, you can ignore this email — nothing will change.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  return { subject, text, html };
}

/**
 * SMTP mailer when configured. Without SMTP outside production the link is
 * printed to the server log so the flow can be tried locally; in production a
 * missing configuration is an error (never a silent no-op).
 */
export function createMailer(env: NodeJS.ProcessEnv = process.env): Mailer {
  const config = smtpConfig(env);
  if (!config) {
    return {
      async send(message) {
        if (env.NODE_ENV === "production") throw new EmailNotConfiguredError();
        console.info(
          `[US-20] SMTP is not configured — verification link for ${message.to} (development only):\n${message.link}`
        );
        return "console";
      },
    };
  }

  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.user ? { user: config.user, pass: config.pass } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  return {
    async send(message) {
      const { subject, text, html } = renderVerificationEmail(message);
      await transport.sendMail({ from: config.from, to: message.to, subject, text, html });
      return "smtp";
    },
  };
}
