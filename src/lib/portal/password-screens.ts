// Browser safe helpers for the client portal password screens.
// Keep this file free of server-only imports: the set password form uses it.

import { MIN_PASSWORD_LENGTH } from "./password-reset";

/** Query names that can carry a one-time link secret. */
export const LINK_SECRET_PARAMS = [
  "token_hash",
  "token",
  "code",
  "access_token",
  "refresh_token",
  "provider_token",
  "provider_refresh_token",
] as const;

/**
 * Pages of the password flow. The Google tag (Google Ads and Google Analytics,
 * served from /gymeasure/) is not loaded on these pages, so it can never read
 * a link token from the address or the referrer.
 */
export const PASSWORD_FLOW_PATHS = ["/auth/callback", "/auth/confirm", "/reset-password", "/forgot-password"] as const;

export function isPasswordFlowPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const p = pathname.replace(/\/+$/, "") || "/";
  return PASSWORD_FLOW_PATHS.some((base) => p === base || p.startsWith(base + "/"));
}

/**
 * Runs before any other script on the password pages. If a link secret is in
 * the query, the browser leaves at once for /auth/callback, which parks the
 * token in an HttpOnly cookie and returns to a clean /auth/confirm address.
 * Secrets in the #fragment never reach the server, so they are dropped and the
 * expired link screen is shown. A no-referrer meta tag is added first.
 */
export const STRIP_LINK_SECRETS_SCRIPT =
  '(function(){try{var K=' + JSON.stringify(LINK_SECRET_PARAMS) + ';var u=new URL(location.href);var q=false,f=false,h=location.hash||"";' +
  'for(var i=0;i<K.length;i++){if(u.searchParams.has(K[i]))q=true;if(h.indexOf(K[i]+"=")!==-1)f=true;}' +
  'if(!q&&!f)return;var m=document.createElement("meta");m.name="referrer";m.content="no-referrer";(document.head||document.documentElement).appendChild(m);' +
  'if(q){location.replace("/auth/callback"+u.search);return;}' +
  'history.replaceState(null,"",u.pathname+u.search);location.replace("/reset-password?link=invalid");}catch(e){}})();';

export type PasswordRule = { id: "length" | "mix" | "uncommon"; label: string; ok: boolean };

const COMMON_PASSWORDS = new Set([
  "password", "password1", "password12", "password123", "password1234", "passw0rd123",
  "1234567890", "12345678910", "0123456789", "1234512345", "qwertyuiop", "qwerty12345",
  "iloveyou123", "letmein1234", "welcome123", "admin12345", "grayyachts", "grayyachts1",
  "grayyachts123", "changeme123", "abcd123456", "1111111111", "0000000000",
]);

/** Checklist shown under the new password field, mirroring the server rules. */
export function passwordRules(password: string, email?: string | null): PasswordRule[] {
  const lower = password.toLowerCase();
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  let uncommon =
    password.length > 0 &&
    !COMMON_PASSWORDS.has(lower) &&
    !/^(.)\1+$/.test(password) &&
    !/^(?:0123456789|1234567890|abcdefghijklmnopqrstuvwxyz)+$/.test(lower);
  const local = email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 3 && lower.includes(local)) uncommon = false;
  return [
    { id: "length", label: "At least " + MIN_PASSWORD_LENGTH + " characters", ok: password.length >= MIN_PASSWORD_LENGTH },
    { id: "mix", label: "Mix letters with numbers or symbols", ok: classes >= 2 },
    { id: "uncommon", label: "Not a common password or your email", ok: uncommon },
  ];
}

export const PASSWORD_ERROR_TEXT: Record<string, string> = {
  password_too_short: "Please choose a stronger password. Use at least " + MIN_PASSWORD_LENGTH + " characters.",
  password_too_weak: "Please choose a stronger password.",
  password_too_long: "Please use 128 characters or fewer.",
  password_mismatch: "The two passwords do not match.",
  password_same_as_old: "Please choose a password you have not used before.",
  password_update_failed: "Your password could not be saved. Please request a new link and try again.",
};
