"use client";

import { useId, useState } from "react";
import { Check, Send } from "lucide-react";
import {
  COMPARE_INQUIRY_ERRORS,
  compareBoatLabel,
  prepareCompareInquiry,
  type CompareBoatIdentity,
} from "@/lib/compare-inquiry";

type Status = "idle" | "sending" | "sent" | "error";

/**
 * Shown under a finished two-boat comparison. Posts through the same
 * `/api/inquiry` path as a listing inquiry — Connor is notified the way he
 * already is, and nothing is emailed or texted to the visitor from here.
 */
export function CompareLeadCard({
  left,
  right,
}: {
  left: CompareBoatIdentity;
  right: CompareBoatIdentity;
}) {
  const id = useId();
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [smsConsent, setSmsConsent] = useState(false);
  const leftLabel = compareBoatLabel(left);
  const rightLabel = compareBoatLabel(right);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status === "sending") return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const prepared = prepareCompareInquiry({
      name: data.get("name"),
      phone: data.get("phone"),
      email: data.get("email"),
      note: data.get("note"),
      smsConsent,
      company: data.get("company"),
      left,
      right,
    });
    if (!prepared.ok) {
      setStatus("error");
      setFallback(null);
      setError(COMPARE_INQUIRY_ERRORS[prepared.error]);
      return;
    }

    setStatus("sending");
    setError(null);
    setFallback(null);
    try {
      const res = await fetch("/api/inquiry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prepared.payload),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        fallbackEmail?: string;
      };
      if (res.ok && json.ok) {
        setStatus("sent");
        return;
      }
      setStatus("error");
      setFallback(json.fallbackEmail ?? "connor@grayyachts.com");
      setError(
        res.status === 429
          ? "Please wait a moment before trying again."
          : json.error === "NOT_CONFIGURED"
            ? "The contact form isn't switched on yet."
            : json.error || "Something went wrong.",
      );
    } catch {
      setStatus("error");
      setFallback("connor@grayyachts.com");
      setError("Network error.");
    }
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="relative overflow-hidden rounded-2xl border border-gold/55 bg-[#060a12]/70 p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_24px_60px_rgba(0,0,0,0.45)] ring-1 ring-inset ring-gold/20 backdrop-blur-xl sm:p-8"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_80%_at_0%_0%,rgba(201,169,110,0.18),transparent_42%),linear-gradient(180deg,rgba(255,255,255,0.05),transparent_28%)]"
      />
      <div className="relative">
        <p className="text-[10px] font-semibold uppercase tracking-[0.22em] text-gold">Gray Yachts</p>
        <h2
          id={`${id}-title`}
          className="mt-2 font-[family-name:var(--font-cormorant)] text-3xl font-light tracking-wide text-text-primary sm:text-4xl"
        >
          Get Connor&apos;s take on these two boats
        </h2>
        <ul className="mt-4 flex flex-wrap gap-2">
          {[leftLabel, rightLabel].map((label, index) => (
            <li
              key={`${index}-${label}`}
              className="max-w-full break-words rounded-full border border-gold/40 bg-gold/10 px-3 py-1 text-xs leading-5 text-gold backdrop-blur-sm"
            >
              {label}
            </li>
          ))}
        </ul>

        {status === "sent" ? (
          <div role="status" aria-live="polite" className="mt-6 rounded-xl border border-gold/40 bg-[#060a12]/50 px-5 py-8 text-center backdrop-blur-sm">
            <Check size={22} className="mx-auto text-gold" aria-hidden />
            <p className="mt-3 font-[family-name:var(--font-cormorant)] text-2xl font-light text-text-primary">
              Thank you
            </p>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-text-secondary">
              Connor has your request and will follow up about these two boats using the contact details you provided.
            </p>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="mt-6 space-y-4" aria-busy={status === "sending"}>
            <div className="absolute left-[-9999px]" aria-hidden="true">
              <label>
                Company
                <input name="company" tabIndex={-1} autoComplete="off" />
              </label>
            </div>

            <div>
              <label className="text-[10px] tracking-[0.22em] text-text-secondary" htmlFor={`${id}-name`}>
                NAME <span className="text-gold">*</span>
              </label>
              <input
                id={`${id}-name`}
                name="name"
                required
                autoComplete="name"
                maxLength={200}
                placeholder="Your name"
                className="mt-2 min-h-11 w-full rounded-lg border border-gold/25 bg-[#060a12]/80 px-3.5 py-2.5 text-sm text-text-primary outline-none transition-colors placeholder:text-text-secondary/50 focus:border-gold"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="text-[10px] tracking-[0.22em] text-text-secondary" htmlFor={`${id}-phone`}>
                  PHONE
                </label>
                <input
                  id={`${id}-phone`}
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  maxLength={60}
                  placeholder="(425) 555-0199"
                  className="mt-2 min-h-11 w-full rounded-lg border border-gold/25 bg-[#060a12]/80 px-3.5 py-2.5 text-sm text-text-primary outline-none transition-colors placeholder:text-text-secondary/50 focus:border-gold"
                />
              </div>
              <div>
                <label className="text-[10px] tracking-[0.22em] text-text-secondary" htmlFor={`${id}-email`}>
                  EMAIL
                </label>
                <input
                  id={`${id}-email`}
                  name="email"
                  type="email"
                  autoComplete="email"
                  maxLength={200}
                  placeholder="you@example.com"
                  className="mt-2 min-h-11 w-full rounded-lg border border-gold/25 bg-[#060a12]/80 px-3.5 py-2.5 text-sm text-text-primary outline-none transition-colors placeholder:text-text-secondary/50 focus:border-gold"
                />
              </div>
            </div>
            <p className="text-xs text-text-secondary">Phone or email — at least one is required.</p>

            <div>
              <label className="text-[10px] tracking-[0.22em] text-text-secondary" htmlFor={`${id}-note`}>
                NOTE
              </label>
              <textarea
                id={`${id}-note`}
                name="note"
                rows={3}
                maxLength={2000}
                placeholder="What do you want Connor to weigh in on?"
                className="mt-2 min-h-11 w-full resize-y rounded-lg border border-gold/25 bg-[#060a12]/80 px-3.5 py-2.5 text-sm text-text-primary outline-none transition-colors placeholder:text-text-secondary/50 focus:border-gold"
              />
            </div>

            <label htmlFor={`${id}-sms`} className="flex items-start gap-2.5 rounded-lg border border-gold/30 bg-[#060a12]/40 p-3 text-xs text-text-secondary backdrop-blur-sm">
              <input
                id={`${id}-sms`}
                name="sms_consent"
                type="checkbox"
                checked={smsConsent}
                onChange={(event) => setSmsConsent(event.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-gold outline-none focus-visible:ring-2 focus-visible:ring-gold"
              />
              <span>
                OK to text me
                <small className="mt-1 block text-text-secondary">
                  Optional, and off unless you tick it. Connor may text the number above about these two boats.
                </small>
              </span>
            </label>

            <button
              type="submit"
              disabled={status === "sending"}
              className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-gold px-6 py-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-bg-primary transition-colors hover:bg-gold-hover focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold disabled:opacity-60"
            >
              {status === "sending" ? "Sending…" : "Get Connor's take"}
              {status !== "sending" && <Send size={14} aria-hidden />}
            </button>

            {status === "error" && error && (
              <p role="alert" className="text-sm leading-relaxed text-text-primary">
                {error}{" "}
                {fallback && (
                  <>
                    Email{" "}
                    <a href={`mailto:${fallback}`} className="text-gold underline">
                      {fallback}
                    </a>{" "}
                    or call{" "}
                    <a href="tel:+14256718474" className="text-gold underline">
                      425-671-8474
                    </a>
                    .
                  </>
                )}
              </p>
            )}
          </form>
        )}
      </div>
    </section>
  );
}
