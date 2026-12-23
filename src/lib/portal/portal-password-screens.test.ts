import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  STRIP_LINK_SECRETS_SCRIPT,
  isPasswordFlowPath,
  passwordRules,
} from "./password-screens";
import { claimsAllowPasswordSetup, isSameSitePost } from "./password-setup";
import { validatePasswordSetup } from "./password-setup";

const SITE = "https://grayyachts.com";
const read = (p: string) => readFileSync(p, "utf8");

describe("Google tag is kept off the password flow pages", () => {
  it("recognises the password flow paths only", () => {
    for (const p of ["/auth/callback", "/auth/confirm", "/auth/confirm/", "/reset-password", "/forgot-password"]) {
      expect(isPasswordFlowPath(p)).toBe(true);
    }
    for (const p of ["/", "/login", "/portal/dashboard", "/sell", "/reset-passwordx", "/auth", null, undefined]) {
      expect(isPasswordFlowPath(p)).toBe(false);
    }
  });

  it("middleware marks those paths and matches them", () => {
    const mw = read("src/middleware.ts");
    expect(mw).toContain('requestHeaders.set("x-gy-pathname", pathname)');
    for (const m of ["/auth/:path*", "/reset-password", "/forgot-password", "/portal/:path*"]) {
      expect(mw).toContain(`"${m}"`);
    }
    expect(mw).toContain('res.headers.set("Referrer-Policy", "no-referrer")');
  });

  it("the tag component returns nothing on those paths", () => {
    const tag = read("src/lib/google-ads.tsx");
    expect(tag).toContain("if (isPasswordFlowPath(pathname)) return null;");
    expect(read("src/app/layout.tsx")).toContain("<GoogleAdsTag />");
  });

  it("password pages send no referrer and strip link secrets early", () => {
    for (const f of ["src/app/(auth)/layout.tsx", "src/app/auth/confirm/page.tsx"]) {
      expect(read(f)).toContain("StripLinkSecrets");
    }
    expect(read("src/app/(auth)/password-privacy.tsx")).toContain('referrer: "no-referrer"');
    expect(STRIP_LINK_SECRETS_SCRIPT).toContain("token_hash");
    expect(STRIP_LINK_SECRETS_SCRIPT).toContain('location.replace("/auth/callback"');
    expect(STRIP_LINK_SECRETS_SCRIPT).toContain("history.replaceState");
  });

  it("the strip script moves a query token to the callback and drops a fragment token", () => {
    const run = (href: string) => {
      const calls: string[] = [];
      const location = {
        href,
        get hash() { return new URL(this.href).hash; },
        replace: (to: string) => calls.push("replace " + to),
      };
      const history = { replaceState: (_a: unknown, _b: unknown, to: string) => calls.push("state " + to) };
      const document = { createElement: () => ({}), head: { appendChild: () => {} }, documentElement: {} };
      new Function("location", "history", "document", "URL", STRIP_LINK_SECRETS_SCRIPT)(location, history, document, URL);
      return calls;
    };
    expect(run(SITE + "/reset-password?token_hash=abc123abc123abc123&type=recovery")).toEqual([
      "replace /auth/callback?token_hash=abc123abc123abc123&type=recovery",
    ]);
    expect(run(SITE + "/reset-password#access_token=xyz&type=recovery")).toEqual([
      "state /reset-password",
      "replace /reset-password?link=invalid",
    ]);
    expect(run(SITE + "/reset-password?link=invalid")).toEqual([]);
    expect(run(SITE + "/auth/confirm?type=recovery")).toEqual([]);
  });
});

describe("Continue button works under the no-referrer policy", () => {
  it("accepts Origin: null only when the browser reports same-origin", () => {
    const req = (h: Record<string, string>) => new Request(SITE + "/api/portal/auth/confirm-link", { method: "POST", headers: h });
    expect(isSameSitePost(req({ origin: "null", "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(isSameSitePost(req({ origin: "null", "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isSameSitePost(req({ origin: "null", "sec-fetch-site": "same-site" }))).toBe(false);
    expect(isSameSitePost(req({ origin: "null" }))).toBe(false);
  });

  it("the Continue page posts a form to confirm-link and never renders a token", () => {
    const page = read("src/app/auth/confirm/page.tsx");
    expect(page).toContain('method="post" action="/api/portal/auth/confirm-link"');
    expect(page).not.toContain("token_hash");
    expect(page).not.toContain("verifyOtp");
  });
});

describe("password checklist mirrors the server rules", () => {
  const ok = (pw: string, email?: string) => passwordRules(pw, email).every((r) => r.ok);
  it("accepts a strong password", () => {
    expect(ok("HarbourLights", "client@example.com")).toBe(true);
    expect(validatePasswordSetup("HarbourLights", "HarbourLights", "client@example.com")).toBeNull();
  });
  it("flags short, single class, common and email passwords", () => {
    expect(passwordRules("Short1")[0].ok).toBe(false);
    expect(passwordRules("abcdefghijkl")[1].ok).toBe(false);
    expect(passwordRules("password12")[2].ok).toBe(false);
    expect(passwordRules("myclient12345", "client@example.com")[2].ok).toBe(false);
    for (const pw of ["Short1", "abcdefghijkl", "password12"]) {
      expect(ok(pw)).toBe(false);
      expect(validatePasswordSetup(pw, pw, "client@example.com")).not.toBeNull();
    }
  });
  it("minimum length is 10", () => {
    expect(passwordRules("Abcdefgh1")[0].label).toBe("At least 10 characters");
    expect(validatePasswordSetup("Abcdef1", "Abcdef1")).toBe("password_too_short");
  });
});

describe("screens keep the approved wording", () => {
  it("uses the approved text", () => {
    expect(read("src/app/auth/confirm/page.tsx")).toContain("Welcome to Your Portal");
    expect(read("src/app/(auth)/reset-password/expired-link.tsx")).toContain("This link is invalid, has expired, or was already used.");
    expect(read("src/app/(auth)/reset-password/wrong-account.tsx")).toContain("Signed In to Another Account");
    expect(read("src/app/(auth)/reset-password/link-sent.tsx")).toContain("If an account exists for that email, a link to set your password is on its way.");
    expect(read("src/app/(auth)/reset-password/set-password-form.tsx")).toContain("Save Password and Open My Portal");
  });
  it("reset password page picks the screen on the server", () => {
    const page = read("src/app/(auth)/reset-password/page.tsx");
    expect(page).toContain("claimsAllowPasswordSetup");
    expect(page).toContain("<WrongAccount />");
    expect(page).toContain("<ExpiredLink />");
  });
});

describe("review fixes", () => {
  const t = (ago: number) => Math.floor(Date.now() / 1000) - ago;

  it("P1: accepts a recent otp session, which is what Supabase verify records for recovery and invite links", () => {
    expect(claimsAllowPasswordSetup({ amr: [{ method: "otp", timestamp: t(60) }] })).toBe(true);
    expect(claimsAllowPasswordSetup({ amr: [{ method: "otp", timestamp: t(29 * 60) }] })).toBe(true);
  });

  it("P1: refuses an otp session older than the limit", () => {
    expect(claimsAllowPasswordSetup({ amr: [{ method: "otp", timestamp: t(31 * 60) }] })).toBe(false);
  });

  it("P1: refuses a plain password session, even with an old otp entry", () => {
    expect(claimsAllowPasswordSetup({ amr: [{ method: "password", timestamp: t(10) }] })).toBe(false);
    expect(
      claimsAllowPasswordSetup({
        amr: [
          { method: "password", timestamp: t(10) },
          { method: "otp", timestamp: t(2 * 60 * 60) },
        ],
      }),
    ).toBe(false);
    expect(claimsAllowPasswordSetup({ amr: [{ method: "otp" }] })).toBe(false);
    expect(claimsAllowPasswordSetup({ amr: ["otp"] })).toBe(false);
  });

  it("P2: forms post, so without JavaScript nothing goes into the URL", () => {
    const setpw = read("src/app/(auth)/reset-password/set-password-form.tsx");
    expect(setpw).toContain('<form method="post" action="/reset-password"');
    const email = read("src/app/(auth)/reset-password/request-link-form.tsx");
    expect(email).toContain('<form method="post" action="/forgot-password"');
  });

  it("P3: links between login and the password pages use full page loads", () => {
    const login = read("src/app/(auth)/login/page.tsx");
    expect(login).toMatch(/<a\s+href="\/forgot-password"/);
    expect(login).not.toMatch(/<Link\s+href="\/forgot-password"/);
    const shell = read("src/app/(auth)/auth-shell.tsx");
    expect(shell).toContain('<a href="/login"');
  });
});

describe("Set Your Password names the account (review P2)", () => {
  const shell = () => read("src/app/(auth)/auth-shell.tsx");

  it("shows the server-verified session email on the set password screen", () => {
    const page = read("src/app/(auth)/reset-password/page.tsx");
    expect(page).toContain("email = user.email ?? null;");
    expect(page).toContain("<SetPasswordForm email={email} />");
    expect(read("src/app/(auth)/reset-password/set-password-form.tsx")).toContain("accountEmail={email}");
  });

  it("renders one plain line right under the title, in the existing subtitle style", () => {
    const s = shell();
    const h2 = s.indexOf("{title}</h2>");
    const line = s.indexOf('<span className="text-text-primary">{accountEmailParts(accountEmail)}</span>');
    expect(s).toContain('For{"\\u00a0"}');
    const subtitle = s.indexOf("{subtitle}</p>");
    expect(h2).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(h2);
    expect(subtitle).toBeGreaterThan(line);
    expect(s).toContain('<p className="mt-2 text-base text-text-secondary [overflow-wrap:anywhere]">');
    expect(s).toContain("{accountEmail ? (");
  });

  it("the account line has no dashes in its words and is plain text for screen readers", () => {
    const s = shell();
    const start = s.indexOf("{accountEmail ? (");
    const block = s.slice(start, s.indexOf(") : null}", start));
    expect(s).toContain("email.split(/(?<=[@.])/)");
    expect(s).toContain("{i > 0 ? <wbr /> : null}");
    expect(block).not.toMatch(/aria-hidden|sr-only|hidden/);
    expect(block.replace(/className="[^"]*"/g, "")).not.toMatch(/[-\u2013\u2014]/);
  });

  it("no other screen passes an account email, and the Continue screen stays as approved", () => {
    for (const f of [
      "src/app/auth/confirm/page.tsx",
      "src/app/(auth)/reset-password/expired-link.tsx",
      "src/app/(auth)/reset-password/wrong-account.tsx",
      "src/app/(auth)/reset-password/link-sent.tsx",
      "src/app/(auth)/reset-password/request-link-form.tsx",
      "src/app/(auth)/forgot-password/page.tsx",
    ]) {
      expect(read(f)).not.toContain("accountEmail");
    }
    const cont = read("src/app/auth/confirm/page.tsx");
    expect(cont).not.toContain("verifyOtp");
    expect(cont).not.toContain("getUser");
  });
});
