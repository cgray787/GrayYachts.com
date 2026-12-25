"use client";

import { useState } from "react";
import { AuthShell, authHelp } from "../auth-shell";
import { LinkSent } from "../reset-password/link-sent";
import { RequestLinkForm } from "../reset-password/request-link-form";

export default function ForgotPasswordPage() {
  const [done, setDone] = useState(false);

  if (done) return <LinkSent />;

  return (
    <AuthShell title="Forgot Password" subtitle="We'll email you a link to choose a new password">
      <div className="space-y-4">
        <p className={authHelp + " text-center"}>Enter the email you use for your client portal.</p>
        <RequestLinkForm buttonLabel="Send Reset Link" onSent={() => setDone(true)} />
      </div>
    </AuthShell>
  );
}
