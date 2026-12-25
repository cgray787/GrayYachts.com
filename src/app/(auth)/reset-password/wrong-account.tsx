"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { AuthShell, authButton, authButtonSecondary, authNote } from "../auth-shell";

// Shown when this browser is signed in to an account, but not through a recent
// password link. The password cannot be set from that session.
export function WrongAccount() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function signOut() {
    setBusy(true);
    try {
      const supabase = createClient();
      if (supabase) await supabase.auth.signOut();
    } catch {
      // Continue to the expired link screen either way.
    }
    router.replace("/reset-password?link=invalid");
    router.refresh();
  }

  return (
    <AuthShell title="Signed In to Another Account" subtitle="Please sign out before setting your password">
      <div className="space-y-4 text-center">
        <div className={authNote}>
          You are signed in to a different account on this browser, so a password cannot be set here. Press Sign Out below. If you have not pressed Continue on your password link yet, open the link from your email again. If that link no longer works, request a new one.
        </div>
        <button type="button" onClick={signOut} disabled={busy} className={authButtonSecondary}>
          {busy ? "Signing out…" : "Sign Out"}
        </button>
        <Link href="/forgot-password" className={authButton}>
          Request a New Link
        </Link>
      </div>
    </AuthShell>
  );
}
