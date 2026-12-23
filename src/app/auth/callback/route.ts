import { NextResponse } from "next/server";
import {
  CONFIRM_PATH,
  LINK_INVALID_PATH,
  PENDING_LINK_COOKIE,
  encodePendingLink,
  isPasswordLinkType,
  isPlausiblePkceCode,
  isPlausibleTokenHash,
  pendingLinkCookieOptions,
  portalOrigin,
  safePasswordNext,
  type PendingLink,
} from "@/lib/portal/password-setup";

export const dynamic = "force-dynamic";

function redirectTo(request: Request, path: string) {
  const origin = portalOrigin(new URL(request.url).origin);
  const res = NextResponse.redirect(origin + path, 303);
  res.headers.set("Cache-Control", "private, no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

// GET /auth/callback
//
// Password links (recovery for resets and first passwords, invite) and PKCE
// ?code= links are NOT verified here. Opening the link only parks the token in
// a short-lived HttpOnly cookie and sends the browser to /auth/confirm, where
// the client presses Continue (POST /api/portal/auth/confirm-link) to use the token. Email
// scanners that open or prefetch links therefore cannot use up the one-time
// token before the client does.
//
// HEAD requests (link prefetch) get the same redirect and never verify.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = searchParams.get("next");

  let pending: PendingLink | null = null;
  if (tokenHash !== null || isPasswordLinkType(type)) {
    if (isPlausibleTokenHash(tokenHash) && isPasswordLinkType(type)) {
      pending = { kind: "otp", tokenHash, type, next: safePasswordNext(next) };
    }
  } else if (code !== null) {
    if (isPlausiblePkceCode(code)) {
      pending = { kind: "pkce", code, next: safePasswordNext(next, "/portal/dashboard") };
    }
  } else {
    // No link data: keep the previous behaviour for plain visits.
    return redirectTo(request, "/login?error=auth");
  }

  if (!pending) return redirectTo(request, LINK_INVALID_PATH);

  const res = redirectTo(request, CONFIRM_PATH + "?type=" + (pending.kind === "otp" ? pending.type : "code"));
  res.cookies.set(PENDING_LINK_COOKIE, encodePendingLink(pending), pendingLinkCookieOptions(portalOrigin(new URL(request.url).origin).startsWith("https://")));
  return res;
}

export const HEAD = GET;

