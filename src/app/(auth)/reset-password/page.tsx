"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Lock } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { MIN_PASSWORD_LENGTH, validateNewPassword } from "@/lib/portal/password-reset";
import { AuthShell, authButton, authInput } from "../auth-shell";

type SessionState = "checking" | "ready" | "missing";

const ERRORS: Record<string, string> = {
  password_too_short: "Use at least " + MIN_PASSWORD_LENGTH + " characters.",
  password_too_long: "Use 128 characters or fewer.",
  password_mismatch: "The two passwords do not match.",
  password_update_failed: "Your password couldn't be updated. Request a new reset link and try again.",
};

export default function ResetPasswordPage() {
  const router = useRouter();
  const [session, setSession] = useState<SessionState>("checking");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const supabase = createClient();
        if (!supabase) {
          if (!cancelled) setSession("missing");
          return;
        }
        // The recovery session is created by /auth/callback before it redirects here.
        const { data } = await supabase.auth.getUser();
        if (!cancelled) setSession(data.user ? "ready" : "missing");
      } catch {
        if (!cancelled) setSession("missing");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const problem = validateNewPassword(password, confirm);
    if (problem) {
      setError(ERRORS[problem]);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/portal/auth/password-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, confirm }),
      });
      if (res.status === 401) {
        setSession("missing");
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(ERRORS[body.error ?? ""] ?? ERRORS.password_update_failed);
        return;
      }
      setDone(true);
      setTimeout(() => {
        router.push("/portal/dashboard");
        router.refresh();
      }, 1500);
    } catch {
      setError("Something went wrong. Please try again in a moment.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell title="Choose a New Password" subtitle="Set a new password for your client portal">
      {session === "checking" && <p className="text-center text-sm text-text-secondary">Checking your reset link…</p>}

      {session === "missing" && (
        <div className="space-y-4 text-center">
          <p role="alert" className="rounded-md border border-error/30 bg-error/10 px-4 py-3 text-sm text-error">
            This reset link is invalid or has expired.
          </p>
          <Link href="/forgot-password" className={authButton}>
            Request a new reset link
          </Link>
        </div>
      )}

      {session === "ready" && done && (
        <p role="status" className="rounded-md border border-gold/30 bg-gold/10 px-4 py-3 text-center text-sm text-text-primary">
          Your password has been updated. Taking you to your portal…
        </p>
      )}

      {session === "ready" && !done && (
        <form onSubmit={onSubmit} className="space-y-5">
          {error && (
            <div role="alert" className="rounded-md border border-error/30 bg-error/10 px-4 py-3 text-sm text-error">
              {error}
            </div>
          )}
          <div className="space-y-2">
            <label htmlFor="password" className="block text-sm font-medium text-text-secondary">
              New Password
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
              <input
                id="password"
                name="password"
                type={show ? "text" : "password"}
                autoComplete="new-password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={authInput + " pr-10"}
              />
              <button
                type="button"
                onClick={() => setShow(!show)}
                aria-label={show ? "Hide password" : "Show password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-text-secondary transition-colors hover:text-text-primary"
              >
                {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <p className="text-xs text-text-secondary">At least {MIN_PASSWORD_LENGTH} characters.</p>
          </div>
          <div className="space-y-2">
            <label htmlFor="confirm" className="block text-sm font-medium text-text-secondary">
              Confirm New Password
            </label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
              <input
                id="confirm"
                name="confirm"
                type={show ? "text" : "password"}
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className={authInput}
              />
            </div>
          </div>
          <button type="submit" disabled={loading} className={authButton}>
            {loading && (
              <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-bg-primary border-t-transparent" />
            )}
            {loading ? "Saving…" : "Save New Password"}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
