import { createClient as createBareClient } from "@supabase/supabase-js";
import { getSupabaseConfig } from "@/lib/supabase/config";
import {
  PASSWORD_RESET_GENERIC_MESSAGE,
  normalizeEmail,
  passwordResetRedirectTo,
} from "@/lib/portal/password-reset";
import { json } from "@/lib/portal/http";
import { isSameSitePost, portalOrigin } from "@/lib/portal/password-setup";

export const dynamic = "force-dynamic";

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
    const origin = portalOrigin(new URL(request.url).origin);
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: passwordResetRedirectTo(origin),
    });
    if (error) console.error("[portal] password reset request failed", error.status ?? "unknown");
  } catch {
    console.error("[portal] password reset request failed");
  }
  return json({ ok: true, message: PASSWORD_RESET_GENERIC_MESSAGE });
}
