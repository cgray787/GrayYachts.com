import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock Supabase server client and its cookie-backed session.
const state = vi.hoisted(() => ({
  verifyCalls: [] as unknown[],
  exchangeCalls: [] as unknown[],
  updateCalls: [] as unknown[],
  signOutCalls: [] as unknown[],
  verifyError: null as null | { code?: string; message?: string },
  exchangeError: null as null | { message?: string },
  updateError: null as null | { code?: string },
  user: null as null | { id: string; email?: string },
  claims: null as unknown,
  claimsError: null as unknown,
  resetCalls: [] as unknown[],
  resetError: null as unknown,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      verifyOtp: async (args: unknown) => {
        state.verifyCalls.push(args);
        return { data: {}, error: state.verifyError };
      },
      exchangeCodeForSession: async (code: unknown) => {
        state.exchangeCalls.push(code);
        return { data: {}, error: state.exchangeError };
      },
      getUser: async () => ({ data: { user: state.user }, error: null }),
      getClaims: async () => ({ data: state.claims ? { claims: state.claims } : null, error: state.claimsError }),
      updateUser: async (args: unknown) => {
        state.updateCalls.push(args);
        return { data: {}, error: state.updateError };
      },
      signOut: async (args: unknown) => {
        state.signOutCalls.push(args);
        return { error: null };
      },
    },
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      resetPasswordForEmail: async (email: string, opts: unknown) => {
        state.resetCalls.push({ email, opts });
        return { error: state.resetError };
      },
    },
  }),
}));

vi.mock("@/lib/supabase/config", () => ({
  getSupabaseConfig: () => ({ url: "https://example.supabase.co", anonKey: "anon" }),
}));

import { GET as callbackGET, HEAD as callbackHEAD } from "@/app/auth/callback/route";
import { POST as confirmPOST } from "@/app/api/portal/auth/confirm-link/route";
import { POST as updatePOST } from "@/app/api/portal/auth/password-update/route";
import { POST as resetPOST } from "@/app/api/portal/auth/password-reset/route";
import {
  PENDING_LINK_COOKIE,
  claimsAllowPasswordSetup,
  decodePendingLink,
  encodePendingLink,
  isSameSitePost,
  portalOrigin,
  safePasswordNext,
  validatePasswordSetup,
  weakPasswordProblem,
} from "@/lib/portal/password-setup";
import { safeNextPath } from "@/lib/portal/password-reset";

const SITE = "https://grayyachts.com";
const HASH = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718";

beforeEach(() => {
  state.verifyCalls = [];
  state.exchangeCalls = [];
  state.updateCalls = [];
  state.signOutCalls = [];
  state.verifyError = null;
  state.exchangeError = null;
  state.updateError = null;
  state.user = null;
  state.claims = null;
  state.claimsError = null;
  state.resetCalls = [];
  state.resetError = null;
});
afterEach(() => vi.useRealTimers());

function cookieValue(res: Response, name: string): string | null {
  const all = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [res.headers.get("set-cookie") ?? ""];
  for (const c of all) {
    const m = c.match(new RegExp("(?:^|,\\s*)" + name + "=([^;]*)"));
    if (m) return m[1];
  }
  return null;
}

describe("GET /auth/callback parks the link without using it (scanner resistant)", () => {
  it("recovery link: no verifyOtp call, token parked in HttpOnly cookie, redirect to /auth/confirm without token", async () => {
    const res = await callbackGET(new Request(SITE + "/auth/callback?next=%2Freset-password&token_hash=" + HASH + "&type=recovery"));
    expect(state.verifyCalls).toHaveLength(0);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(SITE + "/auth/confirm?type=recovery");
    expect(res.headers.get("location")).not.toContain(HASH);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(PENDING_LINK_COOKIE + "=");
    expect(setCookie.toLowerCase()).toContain("httponly");
    expect(setCookie.toLowerCase()).toContain("samesite=lax");
    const parked = decodePendingLink(cookieValue(res, PENDING_LINK_COOKIE));
    expect(parked).toEqual({ kind: "otp", tokenHash: HASH, type: "recovery", next: "/reset-password" });
  });

  it("invite link (first password) is parked the same way", async () => {
    const res = await callbackGET(new Request(SITE + "/auth/callback?token_hash=" + HASH + "&type=invite"));
    expect(state.verifyCalls).toHaveLength(0);
    expect(res.headers.get("location")).toBe(SITE + "/auth/confirm?type=invite");
  });

  it("HEAD prefetch never verifies", async () => {
    const res = await callbackHEAD(new Request(SITE + "/auth/callback?token_hash=" + HASH + "&type=recovery", { method: "HEAD" }));
    expect(state.verifyCalls).toHaveLength(0);
    expect(res.headers.get("location")).toBe(SITE + "/auth/confirm?type=recovery");
  });

  it("repeated scanner opens do not consume the token", async () => {
    for (let i = 0; i < 3; i++) await callbackGET(new Request(SITE + "/auth/callback?token_hash=" + HASH + "&type=recovery"));
    expect(state.verifyCalls).toHaveLength(0);
  });

  it("PKCE code is parked, not exchanged", async () => {
    const res = await callbackGET(new Request(SITE + "/auth/callback?code=0b9a7c1e-1111-4222-8333-444455556666"));
    expect(state.exchangeCalls).toHaveLength(0);
    expect(res.headers.get("location")).toBe(SITE + "/auth/confirm?type=code");
  });

  it.each([
    "token_hash=short&type=recovery",
    "token_hash=" + HASH + "&type=magiclink",
    "token_hash=" + HASH + "&type=signup",
    "token_hash=%3Cscript%3E&type=recovery",
    "code=bad",
  ])("malformed or unsupported link %s goes to the invalid link state", async (q) => {
    const res = await callbackGET(new Request(SITE + "/auth/callback?" + q));
    expect(res.headers.get("location")).toBe(SITE + "/reset-password?link=invalid");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("plain visit keeps the old login redirect", async () => {
    const res = await callbackGET(new Request(SITE + "/auth/callback"));
    expect(res.headers.get("location")).toBe(SITE + "/login?error=auth");
  });

  it("off-site next is dropped", async () => {
    const res = await callbackGET(new Request(SITE + "/auth/callback?token_hash=" + HASH + "&type=recovery&next=https%3A%2F%2Fevil.example"));
    expect(decodePendingLink(cookieValue(res, PENDING_LINK_COOKIE))?.next).toBe("/reset-password");
  });

  it("foreign Host cannot move the redirect off our site", async () => {
    const res = await callbackGET(new Request("https://evil.example/auth/callback?token_hash=" + HASH + "&type=recovery"));
    expect(res.headers.get("location")).toBe(SITE + "/auth/confirm?type=recovery");
  });
});

function confirmReq(cookie: string | null, headers: Record<string, string> = { origin: SITE }) {
  return new Request(SITE + "/api/portal/auth/confirm-link", {
    method: "POST",
    headers: { ...headers, ...(cookie ? { cookie: PENDING_LINK_COOKIE + "=" + cookie } : {}) },
  });
}

describe("POST /api/portal/auth/confirm-link uses the token on button press", () => {
  it("verifies a parked recovery token and goes to set password", async () => {
    const res = await confirmPOST(confirmReq(encodePendingLink({ kind: "otp", tokenHash: HASH, type: "recovery", next: "/reset-password" })));
    expect(state.verifyCalls).toEqual([{ type: "recovery", token_hash: HASH }]);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(SITE + "/reset-password");
    expect(res.headers.get("set-cookie") ?? "").toContain(PENDING_LINK_COOKIE + "=;");
  });

  it("verifies an invite token with type invite", async () => {
    await confirmPOST(confirmReq(encodePendingLink({ kind: "otp", tokenHash: HASH, type: "invite", next: "/reset-password" })));
    expect(state.verifyCalls).toEqual([{ type: "invite", token_hash: HASH }]);
  });

  it("expired or already used token lands on the invalid link state", async () => {
    state.verifyError = { code: "otp_expired", message: "Email link is invalid or has expired" };
    const res = await confirmPOST(confirmReq(encodePendingLink({ kind: "otp", tokenHash: HASH, type: "recovery", next: "/reset-password" })));
    expect(res.headers.get("location")).toBe(SITE + "/reset-password?link=invalid");
  });

  it("second press after the cookie was cleared does not verify again", async () => {
    const res = await confirmPOST(confirmReq(null));
    expect(state.verifyCalls).toHaveLength(0);
    expect(res.headers.get("location")).toBe(SITE + "/reset-password?link=invalid");
  });

  it("tampered cookie is refused without contacting Supabase", async () => {
    const res = await confirmPOST(confirmReq("not-base64-json"));
    expect(state.verifyCalls).toHaveLength(0);
    expect(res.headers.get("location")).toBe(SITE + "/reset-password?link=invalid");
  });

  it("parked link older than 15 minutes is refused", async () => {
    const cookie = encodePendingLink({ kind: "otp", tokenHash: HASH, type: "recovery", next: "/reset-password" });
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 16 * 60 * 1000);
    expect(decodePendingLink(cookie)).toBeNull();
    const res = await confirmPOST(confirmReq(cookie));
    expect(state.verifyCalls).toHaveLength(0);
    expect(res.headers.get("location")).toBe(SITE + "/reset-password?link=invalid");
  });

  it("cross-site POST is refused", async () => {
    const res = await confirmPOST(confirmReq(encodePendingLink({ kind: "otp", tokenHash: HASH, type: "recovery", next: "/reset-password" }), { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(state.verifyCalls).toHaveLength(0);
  });

  it("POST without Origin or Referer is refused", async () => {
    const res = await confirmPOST(confirmReq(encodePendingLink({ kind: "otp", tokenHash: HASH, type: "recovery", next: "/reset-password" }), {}));
    expect(res.status).toBe(403);
  });

  it("PKCE code is exchanged only on press", async () => {
    const res = await confirmPOST(confirmReq(encodePendingLink({ kind: "pkce", code: "0b9a7c1e-1111-4222-8333-444455556666", next: "/portal/dashboard" })));
    expect(state.exchangeCalls).toHaveLength(1);
    expect(res.headers.get("location")).toBe(SITE + "/portal/dashboard");
  });
});

const now = () => Math.floor(Date.now() / 1000);

function updateReq(body: unknown, headers: Record<string, string> = { origin: SITE }) {
  return new Request(SITE + "/api/portal/auth/password-update", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("POST /api/portal/auth/password-update", () => {
  const good = { password: "Harbour7Lights", confirm: "Harbour7Lights" };

  it("sets the password for a recent recovery session and ends other sessions", async () => {
    state.user = { id: "u1", email: "client@example.com" };
    state.claims = { sub: "u1", amr: [{ method: "recovery", timestamp: now() - 30 }] };
    const res = await updatePOST(updateReq(good));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, next: "/portal/dashboard" });
    expect(state.updateCalls).toEqual([{ password: good.password }]);
    expect(state.signOutCalls).toEqual([{ scope: "others" }]);
  });

  it("accepts a recent invite session (first password)", async () => {
    state.user = { id: "u1", email: "client@example.com" };
    state.claims = { sub: "u1", amr: [{ method: "invite", timestamp: now() - 5 }] };
    expect((await updatePOST(updateReq(good))).status).toBe(200);
  });

  it("wrong account: a normal password session cannot set a password here", async () => {
    state.user = { id: "other", email: "other@example.com" };
    state.claims = { sub: "other", amr: [{ method: "password", timestamp: now() - 30 }] };
    const res = await updatePOST(updateReq(good));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "link_session_required" });
    expect(state.updateCalls).toHaveLength(0);
  });

  it("old recovery session (over 30 minutes) is refused", async () => {
    state.user = { id: "u1" };
    state.claims = { sub: "u1", amr: [{ method: "recovery", timestamp: now() - 31 * 60 }] };
    expect((await updatePOST(updateReq(good))).status).toBe(403);
  });

  it("claims that fail verification are refused", async () => {
    state.user = { id: "u1" };
    state.claims = { sub: "u1", amr: [{ method: "recovery", timestamp: now() }] };
    state.claimsError = { message: "bad jwt" };
    expect((await updatePOST(updateReq(good))).status).toBe(403);
  });

  it("claims for a different user than the session are refused", async () => {
    state.user = { id: "u1" };
    state.claims = { sub: "u2", amr: [{ method: "recovery", timestamp: now() }] };
    expect((await updatePOST(updateReq(good))).status).toBe(403);
  });

  it("no session is 401", async () => {
    const res = await updatePOST(updateReq(good));
    expect(res.status).toBe(401);
  });

  it.each([
    [{ password: "short1A", confirm: "short1A" }, "password_too_short"],
    [{ password: "Harbour7Lights", confirm: "Harbour7Lightz" }, "password_mismatch"],
    [{ password: "password123", confirm: "password123" }, "password_too_weak"],
    [{ password: "abcdefghijkl", confirm: "abcdefghijkl" }, "password_too_weak"],
    [{ password: "client12345A", confirm: "client12345A" }, "password_too_weak"],
  ])("rejects bad password %j", async (body, code) => {
    state.user = { id: "u1", email: "client@example.com" };
    state.claims = { sub: "u1", amr: [{ method: "recovery", timestamp: now() }] };
    const res = await updatePOST(updateReq(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: code });
    expect(state.updateCalls).toHaveLength(0);
  });

  it("maps Supabase weak and same-password errors", async () => {
    state.user = { id: "u1", email: "client@example.com" };
    state.claims = { sub: "u1", amr: [{ method: "recovery", timestamp: now() }] };
    state.updateError = { code: "same_password" };
    expect(await (await updatePOST(updateReq(good))).json()).toEqual({ error: "password_same_as_old" });
  });

  it("cross-site POST is refused", async () => {
    state.user = { id: "u1" };
    state.claims = { sub: "u1", amr: [{ method: "recovery", timestamp: now() }] };
    expect((await updatePOST(updateReq(good, { origin: "https://evil.example" }))).status).toBe(403);
    expect(state.updateCalls).toHaveLength(0);
  });
});

describe("POST /api/portal/auth/password-reset does not reveal accounts", () => {
  function resetReq(email: unknown, headers: Record<string, string> = { origin: SITE, "cf-connecting-ip": "203.0.113.10" }, url = SITE) {
    return new Request(url + "/api/portal/auth/password-reset", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ email }),
    });
  }

  it("same answer when Supabase errors (unknown account, rate limit) and when it succeeds", async () => {
    const ok = await resetPOST(resetReq("known@example.com"));
    const okBody = await ok.json();
    state.resetError = { status: 400, message: "user not found" };
    const missing = await resetPOST(resetReq("unknown@example.com"));
    state.resetError = { status: 429, message: "rate limited" };
    const limited = await resetPOST(resetReq("unknown@example.com"));
    expect(ok.status).toBe(200);
    expect(missing.status).toBe(200);
    expect(limited.status).toBe(200);
    expect(await missing.json()).toEqual(okBody);
    expect(await limited.json()).toEqual(okBody);
  });

  it("uses only our own origin in the emailed link", async () => {
    await resetPOST(resetReq("known@example.com", { "cf-connecting-ip": "203.0.113.10" }, "https://evil.example"));
    expect(state.resetCalls[0]).toEqual({
      email: "known@example.com",
      opts: { redirectTo: "https://grayyachts.com/auth/callback?next=%2Freset-password" },
    });
  });

  it("cross-site browser post is refused", async () => {
    expect((await resetPOST(resetReq("known@example.com", { origin: "https://evil.example" }))).status).toBe(403);
    expect(state.resetCalls).toHaveLength(0);
  });
});

describe("helpers", () => {
  it("portalOrigin allows only grayyachts.com hosts", () => {
    expect(portalOrigin("https://grayyachts.com")).toBe("https://grayyachts.com");
    expect(portalOrigin("https://www.grayyachts.com")).toBe("https://www.grayyachts.com");
    for (const bad of ["https://evil.example", "https://grayyachts.com.evil.example", "http://grayyachts.com", null, "garbage"]) {
      expect(portalOrigin(bad)).toBe("https://grayyachts.com");
    }
  });

  it("safeNextPath rejects backslash, encoded slash and whitespace tricks", () => {
    for (const bad of ["/\\evil.example", "/\\\\evil.example", "/x\\..", "/%2F%2Fevil.example", "/%5Cevil.example", "/ /evil", "/\t/evil"]) {
      expect(safeNextPath(bad)).toBe("/portal/dashboard");
    }
    expect(safeNextPath("/portal/documents")).toBe("/portal/documents");
  });

  it("safePasswordNext allows only this flow's pages", () => {
    expect(safePasswordNext("/reset-password")).toBe("/reset-password");
    expect(safePasswordNext("/portal/dashboard")).toBe("/portal/dashboard");
    expect(safePasswordNext("/admin")).toBe("/reset-password");
    expect(safePasswordNext("/reset-password?x=//evil")).toBe("/reset-password");
    expect(safePasswordNext("//evil.example")).toBe("/reset-password");
  });

  it("claimsAllowPasswordSetup fails closed", () => {
    expect(claimsAllowPasswordSetup(null)).toBe(false);
    expect(claimsAllowPasswordSetup({})).toBe(false);
    expect(claimsAllowPasswordSetup({ amr: ["recovery"] })).toBe(false);
    expect(claimsAllowPasswordSetup({ amr: [{ method: "magiclink", timestamp: now() }] })).toBe(false);
    expect(claimsAllowPasswordSetup({ amr: [{ method: "password", timestamp: now() }, { method: "recovery", timestamp: now() - 10 }] })).toBe(true);
  });

  it("weak password checks", () => {
    expect(weakPasswordProblem("Harbour7Lights")).toBeNull();
    expect(weakPasswordProblem("correct horse battery")).toBeNull();
    expect(weakPasswordProblem("aaaaaaaaaaaa")).toBe("password_too_weak");
    expect(weakPasswordProblem("12345678901a".replace("a", "1"))).toBe("password_too_weak");
    expect(weakPasswordProblem("JordanLee2026", "jordʌn")).toBeNull();
    expect(weakPasswordProblem("xxjordanlee99", "jordanlee@example.com")).toBe("password_too_weak");
    expect(validatePasswordSetup("Harbour7Lights", "Harbour7Lights")).toBeNull();
  });

  it("isSameSitePost", () => {
    expect(isSameSitePost(new Request(SITE + "/x", { method: "POST", headers: { origin: SITE } }))).toBe(true);
    expect(isSameSitePost(new Request(SITE + "/x", { method: "POST", headers: { referer: SITE + "/auth/confirm" } }))).toBe(true);
    expect(isSameSitePost(new Request(SITE + "/x", { method: "POST", headers: { origin: "https://evil.example" } }))).toBe(false);
    expect(isSameSitePost(new Request(SITE + "/x", { method: "POST" }))).toBe(false);
  });
});
