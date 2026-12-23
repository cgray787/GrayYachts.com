// Server helpers for the Client Portal first password and reset password flow.
//
// Flow (scanner resistant, one flow for invites and resets):
//   1. The email link opens GET /auth/callback?token_hash=...&type=recovery|invite.
//      The GET does NOT verify the token. It parks the token hash in a
//      short-lived HttpOnly cookie and redirects to /auth/confirm without the
//      token in the URL. Email security scanners that open links (GET) or
//      prefetch them (HEAD) therefore cannot use up the one-time token.
//   2. /auth/confirm shows a Continue button (screen waits for mock approval).
//      Pressing it POSTs to /api/portal/auth/confirm-link, which reads the parked token,
//      verifies it with Supabase (creating the recovery or invite session),
//      and redirects to /reset-password.
//   3. POST /api/portal/auth/password-update sets the password, but only for a
//      session that was created by a recent recovery or invite link (checked
//      from the verified JWT "amr" claim), so a normal signed-in session, for
//      example another account on a shared computer, cannot use this endpoint.

import {
  PASSWORD_RESET_NEXT,
  safeNextPath,
  validateNewPassword,
} from "./password-reset";

/** Link types that may lead to setting a password. */
export const PASSWORD_LINK_TYPES = ["recovery", "invite"] as const;
export type PasswordLinkType = (typeof PASSWORD_LINK_TYPES)[number];

export function isPasswordLinkType(type: string | null | undefined): type is PasswordLinkType {
  return type === "recovery" || type === "invite";
}

/** Supabase token hashes are hex or URL-safe strings; reject anything else early. */
const TOKEN_HASH_RE = /^[A-Za-z0-9_-]{16,512}$/;

export function isPlausibleTokenHash(value: string | null | undefined): value is string {
  return typeof value === "string" && TOKEN_HASH_RE.test(value);
}

/** PKCE authorization codes are UUIDs in Supabase. */
const PKCE_CODE_RE = /^[A-Za-z0-9-]{16,128}$/;

export function isPlausiblePkceCode(value: string | null | undefined): value is string {
  return typeof value === "string" && PKCE_CODE_RE.test(value);
}

// ---------------------------------------------------------------------------
// Redirects: only our own site.
// ---------------------------------------------------------------------------

export const CANONICAL_PORTAL_ORIGIN = "https://grayyachts.com";

const ALLOWED_ORIGINS = new Set([
  "https://grayyachts.com",
  "https://www.grayyachts.com",
]);

function isLocalOrigin(origin: string): boolean {
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin);
}

/**
 * Origin used to build links in emails and redirects. Anything that is not
 * grayyachts.com (or localhost in development) falls back to the canonical
 * site, so a forged Host header cannot send a client to another site.
 */
export function portalOrigin(requestOrigin: string | null | undefined): string {
  if (!requestOrigin) return CANONICAL_PORTAL_ORIGIN;
  let origin: string;
  try {
    origin = new URL(requestOrigin).origin;
  } catch {
    return CANONICAL_PORTAL_ORIGIN;
  }
  if (ALLOWED_ORIGINS.has(origin)) return origin;
  if (isLocalOrigin(origin) && process.env.NODE_ENV !== "production") return origin;
  return CANONICAL_PORTAL_ORIGIN;
}

/** Pages a password link may land on after the password is set or fails. */
const ALLOWED_NEXT = new Set([PASSWORD_RESET_NEXT, "/portal/dashboard", "/login", "/forgot-password"]);

/**
 * Same-site relative path AND on the small allow list for this flow.
 * safeNextPath already rejects absolute URLs, //host, /\\host and control characters.
 */
export function safePasswordNext(next: string | null | undefined, fallback = PASSWORD_RESET_NEXT): string {
  const safe = safeNextPath(next, fallback);
  const pathOnly = safe.split(/[?#]/, 1)[0];
  if (!ALLOWED_NEXT.has(pathOnly)) return fallback;
  if (safe !== pathOnly) return fallback; // no query or fragment smuggling
  return safe;
}

export const CONFIRM_PATH = "/auth/confirm";
export const LINK_INVALID_PATH = "/reset-password?link=invalid";

// ---------------------------------------------------------------------------
// Parked link cookie (set by GET /auth/callback, read by POST /api/portal/auth/confirm-link).
// ---------------------------------------------------------------------------

export const PENDING_LINK_COOKIE = "gy_portal_pw_link";
export const PENDING_LINK_MAX_AGE_SEC = 15 * 60;

export type PendingLink =
  | { kind: "otp"; tokenHash: string; type: PasswordLinkType; next: string }
  | { kind: "pkce"; code: string; next: string };

function b64urlEncode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): string | null {
  try {
    const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function encodePendingLink(link: PendingLink): string {
  return b64urlEncode(JSON.stringify({ ...link, iat: Math.floor(Date.now() / 1000) }));
}

export function decodePendingLink(value: string | null | undefined, nowSec = Math.floor(Date.now() / 1000)): PendingLink | null {
  if (!value || value.length > 2048) return null;
  const raw = b64urlDecode(value);
  if (!raw) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;
  const iat = obj.iat;
  if (typeof iat !== "number" || nowSec - iat > PENDING_LINK_MAX_AGE_SEC || iat - nowSec > 60) return null;
  const next = safePasswordNext(typeof obj.next === "string" ? obj.next : null);
  if (obj.kind === "otp") {
    const tokenHash = typeof obj.tokenHash === "string" ? obj.tokenHash : null;
    const type = typeof obj.type === "string" ? obj.type : null;
    if (!isPlausibleTokenHash(tokenHash) || !isPasswordLinkType(type)) return null;
    return { kind: "otp", tokenHash, type, next };
  }
  if (obj.kind === "pkce") {
    const code = typeof obj.code === "string" ? obj.code : null;
    if (!isPlausiblePkceCode(code)) return null;
    return { kind: "pkce", code, next };
  }
  return null;
}

export function pendingLinkCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    secure,
    sameSite: "lax" as const,
    path: "/",
    maxAge: PENDING_LINK_MAX_AGE_SEC,
  };
}

// ---------------------------------------------------------------------------
// Cross-site POST protection.
// ---------------------------------------------------------------------------

/**
 * True when a POST comes from our own pages. Browsers send Origin on POST;
 * SameSite=Lax cookies are also not sent on cross-site POSTs. Requests with
 * neither Origin nor Referer are refused.
 */
export function isSameSitePost(request: Request): boolean {
  const here = portalOrigin(new URL(request.url).origin);
  const origin = request.headers.get("origin");
  // A page with Referrer-Policy: no-referrer makes browsers send
  // "Origin: null" on form POST navigations (the Continue button). The
  // browser's own Fetch Metadata header still says whether the request came
  // from our site, and page scripts cannot set it, so trust it in that case.
  if (origin === "null") {
    return request.headers.get("sec-fetch-site") === "same-origin";
  }
  if (origin) {
    try {
      return portalOrigin(new URL(origin).origin) === here && new URL(origin).origin === new URL(here).origin;
    } catch {
      return false;
    }
  }
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === new URL(here).origin;
    } catch {
      return false;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Session check: the password may only be set from a recent link session.
// ---------------------------------------------------------------------------

/**
 * Authentication methods (JWT amr claim) that mean "arrived from an email link".
 *
 * Supabase Auth's POST /verify (used by verifyOtp with a token hash, and by
 * the default email links) records the method "otp" for every email link,
 * recovery and invite included (supabase/auth internal/api/verify.go issues
 * the session with models.OTP). Confirmed against a local Supabase Auth
 * v2.200.0: a recovery verification gives amr [{"method":"otp",...}], and the
 * timestamp stays the same after a token refresh. "recovery" and "invite" are
 * kept for flows that record them (for example PKCE links).
 */
export const LINK_AMR_METHODS = ["recovery", "invite", "otp"] as const;

/** How long after opening the link the password may be set. */
export const LINK_SESSION_MAX_AGE_SEC = 30 * 60;

type AmrLike = string | { method?: unknown; timestamp?: unknown };

/**
 * Decide from verified JWT claims whether this session came from a recent
 * recovery or invite link (recorded as "otp" by Supabase verify). Fails
 * closed when amr is missing or undated.
 */
export function claimsAllowPasswordSetup(claims: unknown, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!claims || typeof claims !== "object") return false;
  const amr = (claims as { amr?: unknown }).amr;
  if (!Array.isArray(amr)) return false;
  for (const entry of amr as AmrLike[]) {
    if (!entry || typeof entry !== "object") continue; // string form has no timestamp: refuse
    const method = entry.method;
    const ts = entry.timestamp;
    if (typeof method !== "string" || typeof ts !== "number") continue;
    if (!(LINK_AMR_METHODS as readonly string[]).includes(method)) continue;
    if (nowSec - ts <= LINK_SESSION_MAX_AGE_SEC && ts - nowSec <= 60) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Weak passwords.
// ---------------------------------------------------------------------------

const COMMON_PASSWORDS = new Set([
  "password", "password1", "password12", "password123", "password1234", "passw0rd123",
  "1234567890", "12345678910", "0123456789", "1234512345", "qwertyuiop", "qwerty12345",
  "iloveyou123", "letmein1234", "welcome123", "admin12345", "grayyachts", "grayyachts1",
  "grayyachts123", "changeme123", "abcd123456", "1111111111", "0000000000",
]);

/**
 * Returns an error code for weak passwords, or null. Length and match checks
 * stay in validateNewPassword.
 */
export function weakPasswordProblem(password: unknown, email?: string | null): string | null {
  if (typeof password !== "string") return "password_too_weak";
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return "password_too_weak";
  if (/^(.)\1+$/.test(password)) return "password_too_weak";
  if (/^(?:0123456789|1234567890|abcdefghijklmnopqrstuvwxyz)+$/.test(lower)) return "password_too_weak";
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (classes < 2) return "password_too_weak";
  if (email) {
    const local = email.split("@")[0]?.toLowerCase();
    if (local && local.length >= 3 && lower.includes(local)) return "password_too_weak";
  }
  return null;
}

/** Full check for a new password: length, match, then strength. */
export function validatePasswordSetup(password: unknown, confirm: unknown, email?: string | null): string | null {
  const basic = validateNewPassword(password, confirm);
  if (basic) return basic;
  return weakPasswordProblem(password, email);
}
