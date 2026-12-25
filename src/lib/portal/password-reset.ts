// Self-serve password reset for the Client Portal (Phase 1).
//
// Supabase Auth sends the reset email; the link returns to /auth/callback,
// which exchanges the code (or verifies the token hash) and sends the user to
// the set-new-password page. The response is always the same, whether or not
// the email belongs to an account, so the endpoint cannot be used to discover
// which emails have portal logins.

export const PASSWORD_RESET_NEXT = "/reset-password";

export const PASSWORD_RESET_GENERIC_MESSAGE =
  "If an account exists for that email, a password reset link is on its way.";

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

/** Only same-site relative paths are allowed as a post-auth destination. */
export function safeNextPath(next: string | null | undefined, fallback = "/portal/dashboard"): string {
  if (!next) return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  // Backslashes anywhere, encoded slashes or backslashes, and whitespace can be
  // normalised by browsers into a protocol-relative URL to another host.
  if (next.includes("\\") || /%(?:2f|5c)/i.test(next) || /\s/.test(next)) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(next)) return fallback;
  return next;
}

export function passwordResetRedirectTo(origin: string): string {
  return origin.replace(/\/$/, "") + "/auth/callback?next=" + encodeURIComponent(PASSWORD_RESET_NEXT);
}

export const RECOVERY_OTP_TYPES = ["recovery"] as const;

export function isRecoveryType(type: string | null): boolean {
  return type === "recovery";
}

/** Minimum password length for a new password. */
export const MIN_PASSWORD_LENGTH = 10;

export function validateNewPassword(password: unknown, confirm: unknown): string | null {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return "password_too_short";
  }
  if (password.length > 128) return "password_too_long";
  if (password !== confirm) return "password_mismatch";
  return null;
}
