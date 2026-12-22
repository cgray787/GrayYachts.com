"use client";

import { useState, type FormEvent } from "react";
import { Mail, Send } from "lucide-react";
import { AuthShell, authButton, authInput } from "../auth-shell";

const GENERIC = "If an account exists for that email, a password reset link is on its way.";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/portal/auth/password-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (res.status === 400) {
        setError("Please enter a valid email address.");
        return;
      }
      // Always the same confirmation, whether or not the email has an account.
      setDone(true);
    } catch {
      setError("Something went wrong. Please try again in a moment.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell title="Reset Password" subtitle="We'll email you a link to choose a new password">
      {done ? (
        <div role="status" className="rounded-md border border-gold/30 bg-gold/10 px-4 py-3 text-sm text-text-primary">
          {GENERIC}
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-5">
          {error && (
            <div role="alert" className="rounded-md border border-error/30 bg-error/10 px-4 py-3 text-sm text-error">
              {error}
            </div>
          )}
          <div className="space-y-2">
            <label htmlFor="email" className="block text-sm font-medium text-text-secondary">
              Email Address
            </label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className={authInput}
              />
            </div>
          </div>
          <button type="submit" disabled={loading} className={authButton}>
            {loading ? (
              <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-bg-primary border-t-transparent" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            {loading ? "Sending…" : "Send Reset Link"}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
