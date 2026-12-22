import { createClient } from "@/lib/supabase/server";
import { validateNewPassword } from "@/lib/portal/password-reset";
import { json, unauthorized } from "@/lib/portal/http";

export const dynamic = "force-dynamic";

// POST /api/portal/auth/password-update  { "password": "...", "confirm": "..." }
// Sets a new password for the current session, which after a reset link is
// the Supabase recovery session created by /auth/callback. Requires a valid
// signed-in session; answers 401 otherwise.
export async function POST(request: Request) {
  let body: { password?: unknown; confirm?: unknown } | null = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const problem = validateNewPassword(body?.password, body?.confirm);
  if (problem) return json({ error: problem }, 400);

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return unauthorized();
    const { error } = await supabase.auth.updateUser({ password: body!.password as string });
    if (error) return json({ error: "password_update_failed" }, 400);
    return json({ ok: true });
  } catch {
    return json({ error: "password_update_failed" }, 503);
  }
}
