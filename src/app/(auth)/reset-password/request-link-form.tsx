"use client";

import { useState, type FormEvent } from "react";
import { Mail } from "lucide-react";
import { authAlert, authButton, authInput, authLabel } from "../auth-shell";

// Email form used on the expired link screen and the forgot password page.
// The server always answers the same way for a well formed email, so this
// form cannot reveal whether an address has an account.
export function RequestLinkForm({ buttonLabel, onSent }: { buttonLabel: string; onSent: () => void }) {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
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
      onSent();
    } catch {
      setError("Something went wrong. Please try again in a moment.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <form method="post" action="/forgot-password" onSubmit={onSubmit} className="space-y-5 text-left">
      {error && (
        <div role="alert" className={authAlert}>
          {error}
        </div>
      )}
      <div>
        <label htmlFor="email" className={authLabel}>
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
        {loading && (
          <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-bg-primary border-t-transparent" />
        )}
        {loading ? "Sending…" : buttonLabel}
      </button>
    </form>
  );
}
