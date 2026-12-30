import { createClient } from "@/lib/supabase/server";
import { validatePasswordSetup, claimsAllowPasswordSetup, isSameSitePost } from "@/lib/portal/password-setup";
import { json, unauthorized } from "@/lib/portal/http";
import { isPortalUserRemoved } from "@/lib/portal/removed-login";

export const dynamic = "force-dynamic";

// POST /api/portal/auth/password-update  { "password": "...", "confirm": "..." }
// Sets the password for the session created by a password link (first password
// from an invite or a reset). Refuses:
//   - cross-site POSTs (403)
//   - no session (401)
//   - a session that was not created by a recent recovery or invite link,
//     for example another account already signed in on this browser (403
//     link_session_required)
//   - weak, short, long or mismatched passwords (400)
export async function POST(request: Request) {
  if (!isSameSitePost(request)) return json({ error: "forbidden" }, 403);

  let body: { password?: unknown; confirm?: unknown } | null = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user || isPortalUserRemoved(user)) return unauthorized();

    const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
    if (claimsError || !claimsAllowPasswordSetup(claimsData?.claims)) {
      return json({ error: "link_session_required" }, 403);
    }
    if (claimsData?.claims?.sub && claimsData.claims.sub !== user.id) {
      return json({ error: "link_session_required" }, 403);
    }

    const problem = validatePasswordSetup(body?.password, body?.confirm, user.email ?? null);
    if (problem) return json({ error: problem }, 400);

    const { error } = await supabase.auth.updateUser({ password: body!.password as string });
    if (error) {
      const code = (error as { code?: string }).code;
      if (code === "weak_password") return json({ error: "password_too_weak" }, 400);
      if (code === "same_password") return json({ error: "password_same_as_old" }, 400);
      return json({ error: "password_update_failed" }, 400);
    }
    // End any other sessions this account has, for example on a lost device.
    try {
      await supabase.auth.signOut({ scope: "others" });
    } catch {
      // The password is already changed; failing to end other sessions is not fatal.
    }
    return json({ ok: true, next: "/portal/dashboard" });
  } catch {
    return json({ error: "password_update_failed" }, 503);
  }
}
