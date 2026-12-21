import { createClient } from "@/lib/supabase/server";
import { NextResponse } from "next/server";
import { isRecoveryType, safeNextPath } from "@/lib/portal/password-reset";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = searchParams.get("next");
  const safeNext = safeNextPath(next);

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(origin + safeNext);
    }
  }

  // Password reset links sent with the implicit flow arrive with a token hash.
  // Verifying it creates the recovery session used to set a new password.
  if (tokenHash && isRecoveryType(type)) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
    if (!error) {
      return NextResponse.redirect(origin + safeNextPath(next, "/reset-password"));
    }
    return NextResponse.redirect(origin + "/login?error=reset_link");
  }

  return NextResponse.redirect(origin + "/login?error=auth");
}
