import { createHash, randomBytes } from "node:crypto";

/** Links stay valid for one hour. */
export const TOKEN_TTL_MS = 60 * 60 * 1000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * A 256-bit random token for the emailed link. Only its SHA-256 hash is stored,
 * so a database read never reveals a usable link.
 */
export function createVerificationToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashVerificationToken(token) };
}

export function hashVerificationToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function isWellFormedToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN.test(value);
}
