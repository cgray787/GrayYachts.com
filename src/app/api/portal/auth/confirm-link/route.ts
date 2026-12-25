import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import {
  LINK_INVALID_PATH,
  PENDING_LINK_COOKIE,
  decodePendingLink,
  isSameSitePost,
  portalOrigin,
  safePasswordNext,
} from "@/lib/portal/password-setup";

export const dynamic = "force-dynamic";

function redirectTo(request: Request, path: string) {
  const origin = portalOrigin(new URL(request.url).origin);
  const res = NextResponse.redirect(origin + path, 303);
  res.headers.set("Cache-Control", "private, no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

function clearPending(res: NextResponse) {
  res.cookies.set(PENDING_LINK_COOKIE, "", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
}

// POST /api/portal/auth/confirm-link
//
// Called by the Continue button form on the /auth/confirm page (screen waits for mock
// approval). Reads the token parked by GET /auth/callback, verifies it with
// Supabase, and sends the client to the set password page. The token is used
// only here, on an explicit button press, never when the email link is opened.
//
// Failures (expired, already used, missing or tampered cookie) all land on the
// same "link invalid or expired" state, which offers a new link.
export async function POST(request: Request) {
  if (!isSameSitePost(request)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  const cookieHeader = request.headers.get("cookie") ?? "";
  const raw = readCookie(cookieHeader, PENDING_LINK_COOKIE);
  const pending = decodePendingLink(raw);
  if (!pending) return clearPending(redirectTo(request, LINK_INVALID_PATH));

  try {
    const supabase = await createClient();
    if (pending.kind === "otp") {
      const { error } = await supabase.auth.verifyOtp({ type: pending.type, token_hash: pending.tokenHash });
      if (error) return clearPending(redirectTo(request, LINK_INVALID_PATH));
      return clearPending(redirectTo(request, safePasswordNext(pending.next)));
    }
    const { error } = await supabase.auth.exchangeCodeForSession(pending.code);
    if (error) return clearPending(redirectTo(request, LINK_INVALID_PATH));
    // A PKCE sign-in is not a password link unless it was a recovery. The set
    // password endpoint separately checks the session came from a link.
    return clearPending(redirectTo(request, safePasswordNext(pending.next, "/portal/dashboard")));
  } catch {
    return clearPending(redirectTo(request, LINK_INVALID_PATH));
  }
}

function readCookie(header: string, name: string): string | null {
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}
