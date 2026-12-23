import { after } from "next/server";
import { createClient as createBareClient } from "@supabase/supabase-js";
import { getSupabaseConfig } from "@/lib/supabase/config";
import {
  PASSWORD_RESET_GENERIC_MESSAGE,
  normalizeEmail,
  passwordResetRedirectTo,
} from "@/lib/portal/password-reset";
import { json } from "@/lib/portal/http";
import { rateLimited } from "@/lib/rate-limit";
import { resetIpLimitKey } from "./ip-key";
import { isSameSitePost, portalOrigin } from "@/lib/portal/password-setup";

export const dynamic = "force-dynamic";

/** 5 reset requests per IP per 15 minutes (fixed windows, like the other routes). */
export const PASSWORD_RESET_IP_LIMIT = { prefix: "portal-reset", limit: 5, windowS: 15 * 60, onError: "closed" as const };

// POST /api/portal/auth/password-reset  { "email": "..." }
// Starts Supabase Auth's self-serve reset email. Always answers 200 with the
// same message for a well-formed email. Backend only: the "Forgot password?"
// link and the set-new-password page are UI and wait for mock approval.
export async function POST(request: Request) {
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  // Browser form posts carry Origin; refuse cross-site posts. Requests without
  // Origin or Referer (for example server-side callers) are still allowed,
  // because this endpoint only ever sends the same generic answer.
  if ((request.headers.get("origin") || request.headers.get("referer")) && !isSameSitePost(request)) {
    return json({ error: "forbidden" }, 403);
  }

  const email = normalizeEmail((body as { email?: unknown } | null)?.email);
  if (!email) return json({ error: "invalid_email" }, 400);

  // Per IP cap, before Supabase is called, so one network cannot use up the
  // hook's overall send caps. A limited request gets the same generic answer,
  // so it reveals nothing. Only Cloudflare's cf-connecting-ip is used, never
  // x-forwarded-for, which a caller can set. If that header is missing, or the
  // limiter is unavailable (onError closed), no reset email is sent and the
  // same generic answer is returned. The shared rate limiter is unchanged.
  const ip = request.headers.get("cf-connecting-ip")?.trim() || null;
  // IPv6 callers are counted per /64 network; IPv4 per address (see ip-key.ts).
  const rl = ip ? await rateLimited(resetIpLimitKey(ip), PASSWORD_RESET_IP_LIMIT) : { limited: true, via: "no-cf-ip" };


  // Answer straight away and ask Supabase afterwards. Supabase answers faster
  // for an unknown address than for a known one (it sends an email only for a
  // known one), so waiting for it would reveal which addresses have accounts
  // through response time. after() keeps the work alive past the response,
  // including on Cloudflare through ctx.waitUntil.
  if (rl.limited) {
    console.error("[portal] password reset not sent: per IP limit or limiter unavailable", rl.via);
    return json({ ok: true, message: PASSWORD_RESET_GENERIC_MESSAGE });
  }
  const origin = portalOrigin(new URL(request.url).origin);
  const sendResetEmail = async () => {
    try {
      const { url, anonKey } = getSupabaseConfig();
      // Implicit-flow client on purpose: the reset link is opened from an email,
      // often in a different browser than the one that asked for it, where a
      // PKCE code verifier cookie would not exist. The callback accepts the
      // token hash, which requires the Supabase recovery email template to link
      // to {{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=recovery (see
      // supabase/templates/recovery.html and docs/portal-password-reset.md).
      // The default template returns tokens in the URL fragment, which never
      // reaches the server, so that template change is required before reset
      // is enabled for clients.
      const supabase = createBareClient(url, anonKey, {
        auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      // Only grayyachts.com (or localhost in development) is used, so a forged
      // Host header cannot put another site into the emailed link.
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: passwordResetRedirectTo(origin),
      });
      // Status only: never the address or any token.
      if (error) console.error("[portal] password reset request failed", error.status ?? "unknown");
    } catch {
      console.error("[portal] password reset request failed");
    }
  };
  try {
    after(sendResetEmail);
  } catch {
    // No request scope (should not happen on a route): still send, without waiting.
    void sendResetEmail();
  }
  return json({ ok: true, message: PASSWORD_RESET_GENERIC_MESSAGE });
}
