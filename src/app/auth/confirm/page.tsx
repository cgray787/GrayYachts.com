import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AuthShell, authButton, authSmall, authHelp } from "@/app/(auth)/auth-shell";
import { StripLinkSecrets, passwordPageMetadata } from "@/app/(auth)/password-privacy";
import {
  LINK_INVALID_PATH,
  PENDING_LINK_COOKIE,
  decodePendingLink,
} from "@/lib/portal/password-setup";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  ...passwordPageMetadata,
  title: "Welcome to Your Portal | Gray Yachts",
};

// GET /auth/confirm
//
// Shown after an email password link opens /auth/callback, which parked the
// token in an HttpOnly cookie without using it. Nothing here verifies the
// token: only pressing Continue (a same-site form POST to
// /api/portal/auth/confirm-link) does, so email security scanners that open
// the page cannot use the link. No token is ever rendered into this page.
export default async function ConfirmPage() {
  const store = await cookies();
  const pending = decodePendingLink(store.get(PENDING_LINK_COOKIE)?.value);
  if (!pending) redirect(LINK_INVALID_PATH);

  return (
    <>
      <StripLinkSecrets />
      <AuthShell title="Welcome to Your Portal" subtitle="One more step to set your password">
        <div className="space-y-4 text-center">
          <p className={authHelp}>
            Press Continue to open your secure password page. We ask for this press so email security checks cannot use your link before you do.
          </p>
          <form method="post" action="/api/portal/auth/confirm-link">
            <button type="submit" className={authButton}>
              Continue
            </button>
          </form>
          <p className={authSmall}>This link works once and only for you.</p>
        </div>
      </AuthShell>
    </>
  );
}
