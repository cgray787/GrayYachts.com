import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { claimsAllowPasswordSetup } from "@/lib/portal/password-setup";
import { isPortalUserRemoved } from "@/lib/portal/removed-login";
import { passwordPageMetadata } from "../password-privacy";
import { ExpiredLink } from "./expired-link";
import { SetPasswordForm } from "./set-password-form";
import { WrongAccount } from "./wrong-account";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  ...passwordPageMetadata,
  title: "Set Your Password | Gray Yachts",
};

// GET /reset-password
//
// Chooses the screen on the server, so no password form is shown to a session
// that could not save a password:
//   - ?link=invalid, no session, or a removed login: Link Expired (request a
//     new link)
//   - signed in, but not through a recent recovery or invite link: Signed In
//     to Another Account
//   - recent recovery or invite session: Set Your Password
// The save endpoint repeats these checks.
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  if (params.link === "invalid") return <ExpiredLink />;

  let state: "expired" | "wrong" | "ready" = "expired";
  let email: string | null = null;
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    // A removed login is treated as signed out, as the save endpoint does.
    if (user && !isPortalUserRemoved(user)) {
      const { data: claimsData, error } = await supabase.auth.getClaims();
      const sameUser = !claimsData?.claims?.sub || claimsData.claims.sub === user.id;
      if (!error && sameUser && claimsAllowPasswordSetup(claimsData?.claims)) {
        state = "ready";
        email = user.email ?? null;
      } else {
        state = "wrong";
      }
    }
  } catch {
    state = "expired";
  }

  if (state === "ready") return <SetPasswordForm email={email} />;
  if (state === "wrong") return <WrongAccount />;
  return <ExpiredLink />;
}
