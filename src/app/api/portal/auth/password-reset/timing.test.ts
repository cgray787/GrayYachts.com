import { describe, expect, it, vi } from "vitest";

// next/server after() needs a request scope; in tests run the task right away
// but record that it was scheduled through after().
const scheduled: unknown[] = [];
vi.mock("next/server", async (orig) => {
  const mod = (await orig()) as Record<string, unknown>;
  return {
    ...mod,
    after: (task: () => unknown) => {
      scheduled.push(task);
      void (task as () => Promise<void>)();
    },
  };
});

let release: (() => void) | null = null;
const resetCalls: string[] = [];
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      resetPasswordForEmail: (email: string) => {
        resetCalls.push(email);
        // Supabase stays slow, as it is when it sends an email.
        return new Promise((resolve) => {
          release = () => resolve({ error: null });
        });
      },
    },
  }),
}));
vi.mock("@/lib/supabase/config", () => ({
  getSupabaseConfig: () => ({ url: "https://example.supabase.co", anonKey: "anon" }),
}));

import { POST } from "./route";

describe("POST /api/portal/auth/password-reset replies without waiting for Supabase", () => {
  it("returns the generic answer while the Supabase request is still pending", async () => {
    const req = new Request("https://grayyachts.com/api/portal/auth/password-reset", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://grayyachts.com", "cf-connecting-ip": "203.0.113.9" },
      body: JSON.stringify({ email: "known@example.com" }),
    });
    const res = await Promise.race([
      POST(req),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
    ]);
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    expect(await res!.json()).toMatchObject({ ok: true });
    expect(scheduled).toHaveLength(1);
    expect(resetCalls).toEqual(["known@example.com"]);
    release?.();
  });
});
