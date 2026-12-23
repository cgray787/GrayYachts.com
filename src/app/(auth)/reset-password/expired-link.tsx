"use client";

import { useState } from "react";
import { AuthShell, authAlert, authHelp } from "../auth-shell";
import { LinkSent } from "./link-sent";
import { RequestLinkForm } from "./request-link-form";

export function ExpiredLink() {
  const [sent, setSent] = useState(false);
  if (sent) return <LinkSent />;
  return (
    <AuthShell title="Link Expired" subtitle="This password link can no longer be used">
      <div className="space-y-4 text-center">
        <div role="alert" className={authAlert}>
          This link is invalid, has expired, or was already used.
        </div>
        <p className={authHelp}>Enter your email and we will send you a new link to set your password.</p>
        <RequestLinkForm buttonLabel="Email Me a New Link" onSent={() => setSent(true)} />
      </div>
    </AuthShell>
  );
}
