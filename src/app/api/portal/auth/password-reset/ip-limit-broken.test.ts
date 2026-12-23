import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { brokenLimiterNamespace, fakeLimiterNamespace } from "@/test/limiter-namespace";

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
const cf: { env: Record<string, unknown> } = { env: {} };
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: async () => ({ env: cf.env }) }));

import { POST } from "./route";

function req() {
  return new Request("https://grayyachts.com/api/portal/auth/password-reset", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://grayyachts.com", "cf-connecting-ip": "203.0.113.9" },
    body: JSON.stringify({ email: "client@example.com" }),
  });
}
const hdrs = (r: Response) => [...r.headers.entries()].sort();

describe("password reset with a genuinely failing limiter", () => {
  beforeEach(() => {
    resetCalls.length = 0;
    vi.stubEnv("NODE_ENV", "production");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  for (const mode of ["throw", "error"] as const) {
    it(`limiter ${mode}: sends nothing and replies exactly like a normal request`, async () => {
      cf.env = { RATE_LIMITER: fakeLimiterNamespace() };
      const ok = await POST(req());
      const okBody = await ok.json();
      await new Promise((r) => setTimeout(r, 10));
      expect(resetCalls).toEqual(["client@example.com"]);
      resetCalls.length = 0;

      const broken = brokenLimiterNamespace({ mode });
      cf.env = { RATE_LIMITER: broken };
      const res = await POST(req());
      await new Promise((r) => setTimeout(r, 10));
      expect(broken.calls).toBeGreaterThan(0);
      expect(res.status).toBe(ok.status);
      expect(await res.json()).toEqual(okBody);
      expect(hdrs(res)).toEqual(hdrs(ok));
      expect(resetCalls).toEqual([]);
    });
  }

  it("limiter binding missing in production: sends nothing and replies exactly like a normal request", async () => {
    cf.env = { RATE_LIMITER: fakeLimiterNamespace() };
    const ok = await POST(req());
    const okBody = await ok.json();
    await new Promise((r) => setTimeout(r, 10));
    resetCalls.length = 0;
    cf.env = {};
    const res = await POST(req());
    await new Promise((r) => setTimeout(r, 10));
    expect(res.status).toBe(ok.status);
    expect(await res.json()).toEqual(okBody);
    expect(hdrs(res)).toEqual(hdrs(ok));
    expect(resetCalls).toEqual([]);
  });
});
