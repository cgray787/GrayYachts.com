import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (orig) => {
  const mod = (await orig()) as Record<string, unknown>;
  return { ...mod, after: (task: () => unknown) => void (task as () => Promise<void>)() };
});
const resetCalls: string[] = [];
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      resetPasswordForEmail: async (email: string) => {
        resetCalls.push(email);
        return { error: null };
      },
    },
  }),
}));
vi.mock("@/lib/supabase/config", () => ({
  getSupabaseConfig: () => ({ url: "https://example.supabase.co", anonKey: "anon" }),
}));
const limiter = { limited: false };
const policies: unknown[] = [];
vi.mock("@/lib/rate-limit", () => ({
  clientIp: (r: Request) => r.headers.get("cf-connecting-ip") ?? "unknown",
  rateLimited: async (_ip: string, policy: unknown) => {
    policies.push(policy);
    return { limited: limiter.limited, via: "do", retryAfterS: 60 };
  },
}));

import { POST, PASSWORD_RESET_IP_LIMIT } from "./route";

function req(email = "client@example.com") {
  return new Request("https://grayyachts.com/api/portal/auth/password-reset", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://grayyachts.com", "cf-connecting-ip": "203.0.113.9" },
    body: JSON.stringify({ email }),
  });
}

describe("password reset per IP cap", () => {
  beforeEach(() => {
    resetCalls.length = 0;
    limiter.limited = false;
  });

  it("is 5 per 15 minutes and fails open if the limiter is unavailable", () => {
    expect(PASSWORD_RESET_IP_LIMIT).toMatchObject({ limit: 5, windowS: 900, onError: "open" });
  });

  it("asks Supabase when under the cap", async () => {
    const res = await POST(req());
    await new Promise((r) => setTimeout(r, 10));
    expect(res.status).toBe(200);
    expect(resetCalls).toEqual(["client@example.com"]);
  });

  it("gives the same generic answer and does not call Supabase when limited", async () => {
    const ok = await POST(req());
    const okBody = await ok.json();
    resetCalls.length = 0;
    limiter.limited = true;
    const res = await POST(req());
    await new Promise((r) => setTimeout(r, 10));
    expect(res.status).toBe(ok.status);
    expect(await res.json()).toEqual(okBody);
    expect(res.headers.get("retry-after")).toBeNull();
    expect(resetCalls).toEqual([]);
  });
});
