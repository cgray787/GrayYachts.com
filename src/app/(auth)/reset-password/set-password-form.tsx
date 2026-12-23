"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Check, Circle, Eye, EyeOff, Lock } from "lucide-react";
import { MIN_PASSWORD_LENGTH } from "@/lib/portal/password-reset";
import { PASSWORD_ERROR_TEXT, passwordRules } from "@/lib/portal/password-screens";
import { AuthShell, authAlert, authButton, authInput, authLabel } from "../auth-shell";

export function SetPasswordForm({ email }: { email: string | null }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [weak, setWeak] = useState(false);
  const [done, setDone] = useState(false);
  const rules = passwordRules(password, email);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setWeak(false);
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(PASSWORD_ERROR_TEXT.password_too_short);
      setWeak(true);
      return;
    }
    if (password !== confirm) {
      setError(PASSWORD_ERROR_TEXT.password_mismatch);
      return;
    }
    if (rules.some((r) => !r.ok)) {
      setError(PASSWORD_ERROR_TEXT.password_too_weak);
      setWeak(true);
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
        router.replace("/reset-password?link=invalid");
        return;
      }
      if (res.status === 403) {
        router.replace("/reset-password");
        router.refresh();
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        const code = body.error ?? "";
        setError(PASSWORD_ERROR_TEXT[code] ?? PASSWORD_ERROR_TEXT.password_update_failed);
        setWeak(code === "password_too_weak" || code === "password_too_short");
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
    <AuthShell title="Set Your Password" accountEmail={email} subtitle="Choose a password for your Gray Yachts client portal">
      {done ? (
        <p role="status" className="rounded-md border border-gold/30 bg-gold/10 px-4 py-3 text-center text-base text-text-primary">
          Your password has been saved. Taking you to your portal…
        </p>
      ) : (
        <form method="post" action="/reset-password" onSubmit={onSubmit} noValidate>
          {error && (
            <div role="alert" className={authAlert + " mb-5"}>
              {error}
            </div>
          )}
          <div className="mb-5">
            <label htmlFor="password" className={authLabel}>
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
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-describedby="password-rules"
                aria-invalid={weak || undefined}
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
            <ul id="password-rules" className="mt-3 space-y-1.5 text-base leading-[1.4] text-text-secondary">
              {rules.map((rule) => (
                <li key={rule.id} className={"flex items-center gap-2 " + (rule.ok ? "text-[#9fd3a8]" : "")}>
                  {rule.ok ? (
                    <Check className="h-4 w-4 flex-none" strokeWidth={2.5} aria-hidden />
                  ) : (
                    <Circle className="h-4 w-4 flex-none" strokeWidth={2} aria-hidden />
                  )}
                  <span>
                    {rule.label}
                    <span className="sr-only">{rule.ok ? " (met)" : " (not met yet)"}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="mb-5">
            <label htmlFor="confirm" className={authLabel}>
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
            {loading ? "Saving…" : "Save Password and Open My Portal"}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
