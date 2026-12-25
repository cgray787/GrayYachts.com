"use client";

import Link from "next/link";
import { Anchor } from "lucide-react";

// Shared frame for the password reset pages, matching the /login
// "Welcome Aboard" navy-and-gold layout. Used by the approved first password
// and reset screens (Continue, set password, link expired, wrong account,
// reset link sent).
export function AuthShell({
  title,
  subtitle,
  accountEmail,
  children,
}: {
  title: string;
  subtitle: string;
  // Optional line naming the account, shown right under the title.
  accountEmail?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen">
      <div className="relative hidden w-1/2 lg:block">
        <div className="absolute inset-0 bg-gradient-to-b from-[#0a1628] to-[#060a12]" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_40%,rgba(201,169,110,0.12),transparent_60%)]" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#060a12]/80 via-transparent to-transparent" />
        <div className="absolute bottom-12 left-12 z-10">
          <h1 className="font-[family-name:var(--font-cormorant)] text-4xl font-light tracking-[0.35em] text-gold">
            GRAY YACHTS
          </h1>
          <p className="mt-3 text-sm tracking-wide text-text-secondary">Your Vessel. Your World. Your Portal.</p>
        </div>
      </div>

      <div className="relative flex w-full items-center justify-center bg-bg-primary px-6 py-16 lg:w-1/2">
        <Link href="/" className="absolute left-6 top-6 flex items-center gap-2 transition-opacity hover:opacity-80">
          <Anchor className="h-5 w-5 text-gold" strokeWidth={1.5} />
          <span className="font-[family-name:var(--font-cormorant)] text-sm tracking-[0.25em] text-gold">GRAY YACHTS</span>
        </Link>

        <div className="w-full max-w-md">
          <div className="rounded-2xl border border-gold/15 bg-[linear-gradient(180deg,rgba(255,255,255,0.045),rgba(255,255,255,0.015)),rgba(17,24,39,0.72)] p-6 shadow-[0_10px_40px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.05)] backdrop-blur-xl lg:p-8"
            style={{ background: "linear-gradient(180deg,rgba(255,255,255,0.045),rgba(255,255,255,0.015)),rgba(17,24,39,0.72)" }}
          >
            <div className="mb-6 flex justify-center">
              <Anchor className="h-10 w-10 text-gold" strokeWidth={1.5} />
            </div>
            <div className="mb-6 text-center">
              <h2 className="font-[family-name:var(--font-cormorant)] text-3xl font-light text-text-primary">{title}</h2>
              {accountEmail ? (
                <p className="mt-2 text-base text-text-secondary [overflow-wrap:anywhere]">
                  For{"\u00a0"}
                  <span className="text-text-primary">{accountEmailParts(accountEmail)}</span>
                </p>
              ) : null}
              <p className="mt-2 text-base text-text-secondary">{subtitle}</p>
            </div>
            {children}
          </div>
          <p className="mt-6 text-center text-sm">
            {/* Full page load so /login loads its Google tag again. */}
            <a href="/login" className="text-gold transition-colors hover:text-gold-hover">
              Back to sign in
            </a>
          </p>
        </div>
      </div>
    </div>
  );
}

// Lets a long email wrap after "@" or "." instead of in the middle of a word.
// The <wbr> elements add no text, so screen readers read the address as is.
function accountEmailParts(email: string) {
  return email.split(/(?<=[@.])/).map((part, i) => (
    <span key={i}>
      {i > 0 ? <wbr /> : null}
      {part}
    </span>
  ));
}

export const authInput =
  "w-full rounded-md border border-border bg-bg-secondary py-2.5 pl-10 pr-4 text-sm text-text-primary placeholder:text-text-secondary/50 focus:border-gold focus:outline-none focus:ring-1 focus:ring-gold";
export const authButton =
  "flex min-h-11 w-full items-center justify-center gap-2 rounded-md bg-gold py-2.5 text-sm font-semibold text-bg-primary transition-colors hover:bg-gold-hover disabled:cursor-not-allowed disabled:opacity-60";
export const authButtonSecondary =
  "flex min-h-11 w-full items-center justify-center gap-2 rounded-md border border-gold/40 bg-transparent py-2.5 text-sm font-semibold text-gold transition-colors hover:bg-gold/10 disabled:cursor-not-allowed disabled:opacity-60";
export const authLabel = "mb-2 block text-[15px] font-medium text-text-secondary";
export const authAlert =
  "rounded-md border border-error/30 bg-error/10 px-4 py-3 text-base text-error";
export const authNote =
  "rounded-md border border-gold/30 bg-gold/10 px-4 py-3 text-base leading-normal text-text-primary";
export const authHelp = "text-base leading-[1.55] text-text-secondary";
export const authSmall = "text-center text-[15px] text-text-secondary";
