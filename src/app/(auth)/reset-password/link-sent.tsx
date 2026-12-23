import { Mail } from "lucide-react";
import { AuthShell, authHelp, authNote } from "../auth-shell";

// "Check Your Email" screen, shown after a reset link is requested.
export function LinkSent() {
  return (
    <AuthShell title="Check Your Email" subtitle="Password link requested">
      <div className="space-y-4 text-center">
        <div className="flex justify-center">
          <Mail className="h-7 w-7 text-gold" strokeWidth={1.5} />
        </div>
        <div role="status" className={authNote}>
          If an account exists for that email, a link to set your password is on its way. It can take a few minutes to arrive, so please check your spam folder too.
        </div>
        <p className={authHelp}>Each link works once. If it has expired, you can request a new one.</p>
      </div>
    </AuthShell>
  );
}
