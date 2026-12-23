import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (orig) => {
  const mod = (await orig()) as Record<string, unknown>;
  return { ...mod, after: (task: () => unknown) => void (task as () => Promise<void>)() };
});
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { resetPasswordForEmail: async () => ({ error: null }) } }),
}));
vi.mock("@/lib/supabase/config", () => ({
  getSupabaseConfig: () => ({ url: "https://example.supabase.co", anonKey: "anon" }),
}));
const keys: string[] = [];
vi.mock("@/lib/rate-limit", () => ({
  clientIp: (r: Request) => r.headers.get("cf-connecting-ip") ?? "unknown",
  rateLimited: async (ip: string) => {
    keys.push(ip);
    return { limited: false, via: "do", retryAfterS: 60 };
  },
}));

import { POST } from "./route";

function req(ip?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", origin: "https://grayyachts.com" };
  if (ip !== undefined) headers["cf-connecting-ip"] = ip;
  return new Request("https://grayyachts.com/api/portal/auth/password-reset", {
    method: "POST",
    headers,
    body: JSON.stringify({ email: "client@example.com" }),
  });
}

describe("password reset route passes the grouped key to the limiter", () => {
  beforeEach(() => {
    keys.length = 0;
  });

  it("uses the /64 for IPv6 and the IPv4 for mapped and plain IPv4", async () => {
    for (const ip of ["2001:db8:1:2::abcd", "2001:DB8:1:2:9:9:9:9", "::ffff:203.0.113.9", "203.0.113.9", "not-an-ip"]) {
      expect((await POST(req(ip))).status).toBe(200);
    }
    expect(keys).toEqual(["2001:db8:1:2::/64", "2001:db8:1:2::/64", "203.0.113.9", "203.0.113.9", "not-an-ip"]);
  });

  it("does not call the limiter when cf-connecting-ip is missing or blank", async () => {
    expect((await POST(req())).status).toBe(200);
    expect((await POST(req("   "))).status).toBe(200);
    expect(keys).toEqual([]);
  });
});
