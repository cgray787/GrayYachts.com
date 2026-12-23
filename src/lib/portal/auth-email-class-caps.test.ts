import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimiterDO } from "@/lib/rate-limiter-do";
import { fakeState } from "@/test/limiter-namespace";
import { handleSendEmailHook } from "./auth-email-hook";
import { duplicateKey, makeEmailGuard } from "./auth-email-guard-client";
import { memoryGuard } from "./auth-email-test-guard";

// Test-only values, not real secrets.
const SECRET_BYTES = new Uint8Array(32).map((_, i) => (i * 7 + 3) % 256);
const SECRET = "v1,whsec_" + btoa(String.fromCharCode(...SECRET_BYTES));
const ENV = {
  PORTAL_AUTH_EMAIL_HOOK_ENABLED: "on",
  PORTAL_AUTH_EMAIL_HOOK_SECRET: SECRET,
  GMAIL_OAUTH_CLIENT_ID: "test-client-id",
  GMAIL_OAUTH_CLIENT_SECRET: "test-gmail-client-secret",
  GMAIL_REFRESH_TOKEN_GRAYYACHTS: "test-refresh-token-value",
};
const TOKEN_HASH = "7d5b7b1964cf5d388340a7f04f1dbb5eeb6c7b52ef8270e1737a58d0";

async function sign(id: string, ts: number, body: string) {
  const k = await crypto.subtle.importKey("raw", SECRET_BYTES as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return "v1," + btoa(String.fromCharCode(...mac));
}

/** A signed hook request. kind: welcome = recovery for a client who never signed in; reset = recovery after sign in; invite = Supabase invite. */
async function hookRequest(kind: "welcome" | "reset" | "invite", n: number, email = `client${n}@example.com`) {
  const user: Record<string, unknown> = { id: `u${n}`, email, user_metadata: { first_name: "Jordan" } };
  if (kind === "reset") user.last_sign_in_at = "2026-12-01T00:00:00Z";
  const body = JSON.stringify({
    user,
    email_data: { token_hash: TOKEN_HASH + n.toString(16).padStart(4, "0"), email_action_type: kind === "invite" ? "invite" : "recovery" },
  });
  const id = "msg_" + Math.random().toString(36).slice(2);
  const ts = Math.floor(Date.now() / 1000);
  return new Request("https://grayyachts.com/api/portal/auth/send-email-hook", {
    method: "POST",
    headers: { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": await sign(id, ts, body) },
    body,
  });
}

function google(sendStatus = 200) {
  return vi.fn(async (url: string | URL | Request) => {
    if (String(url).includes("oauth2")) return Response.json({ access_token: "ya29.x" });
    return sendStatus === 200 ? Response.json({ id: "m1" }) : new Response("no", { status: sendStatus });
  }) as unknown as typeof fetch & { mock: { calls: unknown[][] } };
}
const sends = (f: { mock: { calls: unknown[][] } }) => f.mock.calls.filter((c) => String(c[0]).includes("gmail.googleapis.com")).length;

function fakeNamespace() {
  const objects = new Map<string, RateLimiterDO>();
  const states = new Map<string, ReturnType<typeof fakeState>>();
  return {
    idFromName: (n: string) => n,
    get: (id: unknown) => {
      const k = String(id);
      if (!objects.has(k)) {
        const st = fakeState();
        states.set(k, st);
        objects.set(k, new RateLimiterDO(st));
      }
      const o = objects.get(k)!;
      return { fetch: (u: string, i?: RequestInit) => o.fetch(new Request(u, i)) };
    },
    objects,
    states,
  };
}
function stamps(ns: ReturnType<typeof fakeNamespace>): { kind: string; id: string }[] {
  return (ns.states.get("portal-email:caps")?.data.get("pe:stamps") as { kind: string; id: string }[] | undefined) ?? [];
}

async function send(guard: unknown, kind: "welcome" | "reset" | "invite", n: number, email?: string, status = 200) {
  const f = google(status);
  const logs: string[] = [];
  const res = await handleSendEmailHook(await hookRequest(kind, n, email), {
    env: ENV,
    guard: guard as never,
    fetchImpl: f,
    log: (l) => logs.push(l),
  });
  return { status: res.status, sends: sends(f), logs };
}

describe("portal auth email hook: welcome and reset caps counted separately, through the real guard", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-23T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("20 reset requests fill the reset share, and a welcome email that arrives as recovery still goes out", async () => {
    const ns = fakeNamespace();
    const guard = makeEmailGuard(ns, () => 800);
    for (let i = 0; i < 20; i++) expect((await send(guard, "reset", i)).status).toBe(200);
    const blocked = await send(guard, "reset", 100);
    expect(blocked.status).toBe(503);
    expect(blocked.sends).toBe(0);
    const welcome = await send(guard, "welcome", 101);
    expect(welcome.status).toBe(200);
    expect(welcome.sends).toBe(1);
    expect(stamps(ns).filter((s) => s.kind === "welcome")).toHaveLength(1);
    expect(stamps(ns).filter((s) => s.kind === "reset")).toHaveLength(20);
  });

  it("20 welcome emails (arriving as recovery) fill the welcome share, and a reset still goes out", async () => {
    const ns = fakeNamespace();
    const guard = makeEmailGuard(ns, () => 800);
    for (let i = 0; i < 20; i++) expect((await send(guard, "welcome", i)).status).toBe(200);
    const blocked = await send(guard, "welcome", 100);
    expect(blocked.status).toBe(503);
    expect(blocked.logs.join(" ")).toContain("cap_reached welcome");
    expect((await send(guard, "invite", 102)).status).toBe(503);
    const reset = await send(guard, "reset", 101);
    expect(reset.status).toBe(200);
    expect(reset.sends).toBe(1);
  });

  it("keeps the overall 30 per hour across both classes", async () => {
    const guard = makeEmailGuard(fakeNamespace(), () => 800);
    for (let i = 0; i < 20; i++) expect((await send(guard, "reset", i)).status).toBe(200);
    for (let i = 20; i < 30; i++) expect((await send(guard, "welcome", i)).status).toBe(200);
    expect((await send(guard, "welcome", 100)).status).toBe(503);
    expect((await send(guard, "reset", 101)).status).toBe(503);
  });

  it("keeps 5 per hour per recipient across welcome and reset", async () => {
    const guard = makeEmailGuard(fakeNamespace(), () => 800);
    const one = "same@example.com";
    expect((await send(guard, "welcome", 0, one)).status).toBe(200);
    for (let i = 1; i < 5; i++) expect((await send(guard, "reset", i, one)).status).toBe(200);
    const sixth = await send(guard, "reset", 6, one);
    expect(sixth.status).toBe(503);
    expect(sixth.sends).toBe(0);
  });

  it("a definite send failure refunds the slot of its own class", async () => {
    const ns = fakeNamespace();
    const guard = makeEmailGuard(ns, () => 800);
    for (let i = 0; i < 19; i++) expect((await send(guard, "welcome", i)).status).toBe(200);
    expect((await send(guard, "welcome", 50, undefined, 500)).status).toBe(500);
    expect(stamps(ns)).toHaveLength(19);
    expect((await send(guard, "welcome", 51)).status).toBe(200);
    expect((await send(guard, "welcome", 52)).status).toBe(503);

    const ns2 = fakeNamespace();
    const guard2 = makeEmailGuard(ns2, () => 800);
    for (let i = 0; i < 19; i++) expect((await send(guard2, "reset", i)).status).toBe(200);
    expect((await send(guard2, "reset", 50, undefined, 500)).status).toBe(500);
    expect(stamps(ns2)).toHaveLength(19);
    expect((await send(guard2, "reset", 51)).status).toBe(200);
    expect((await send(guard2, "reset", 52)).status).toBe(503);
  });
});

describe("portal auth email hook: expired claim branch of a waiting duplicate", () => {
  /** First claim answers pending; status answers none (the claim expired); the re-claim answers `reclaim`. */
  function expiredGuard(reclaim: "claimed" | "unavailable" | "pending" | "sent") {
    const base = memoryGuard();
    let claims = 0;
    return {
      ...base,
      base,
      async claim(key: string, t?: number) {
        claims++;
        if (claims === 1) {
          base.calls.push("claim");
          return "pending" as const;
        }
        if (reclaim === "unavailable") {
          base.calls.push("claim");
          return "unavailable" as const;
        }
        if (reclaim === "claimed") return base.claim(key, t);
        base.calls.push("claim");
        return reclaim;
      },
      async status() {
        base.calls.push("status");
        return "none" as const;
      },
    };
  }
  const clock = () => {
    let c = Date.now();
    return { nowMs: () => c, sleep: async (ms: number) => void (c += ms) };
  };

  it("re-claim claimed: this attempt sends once and records the result", async () => {
    const guard = expiredGuard("claimed");
    const f = google();
    const res = await handleSendEmailHook(await hookRequest("invite", 1), { env: ENV, guard, fetchImpl: f, ...clock() });
    expect(res.status).toBe(200);
    expect(sends(f)).toBe(1);
    expect(guard.base.calls.filter((c) => c === "claim")).toHaveLength(2);
    expect(guard.base.calls).toContain("caps");
    expect([...guard.base.claims.values()]).toEqual(["sent"]);
  });

  it("re-claim unavailable: answers 200, sends nothing, logs the alert marker", async () => {
    const guard = expiredGuard("unavailable");
    const f = google();
    const logs: string[] = [];
    const res = await handleSendEmailHook(await hookRequest("invite", 1), { env: ENV, guard, fetchImpl: f, log: (l) => logs.push(l), ...clock() });
    expect(res.status).toBe(200);
    expect(sends(f)).toBe(0);
    expect(guard.base.calls).not.toContain("caps");
    expect(logs).toEqual(["[portal-auth-email][ALERT] duplicate: outcome unknown, claim unreadable invite"]);
  });

  for (const held of ["pending", "sent"] as const) {
    it(`re-claim finds the claim already held (${held}): answers 200 and sends nothing`, async () => {
      const guard = expiredGuard(held);
      const f = google();
      const logs: string[] = [];
      const res = await handleSendEmailHook(await hookRequest("invite", 1), { env: ENV, guard, fetchImpl: f, log: (l) => logs.push(l), ...clock() });
      expect(res.status).toBe(200);
      expect(sends(f)).toBe(0);
      expect(guard.base.calls).not.toContain("caps");
      expect(logs.some((l) => l.includes("duplicate ignored"))).toBe(true);
    });
  }
});

describe("portal auth email hook: alert marker on unknown duplicate outcomes", () => {
  it("status unreadable carries the alert marker and no personal data", async () => {
    const base = memoryGuard();
    const key = await duplicateKey(TOKEN_HASH + "0001", "invite");
    base.claims.set(key, "pending");
    const guard = { ...base, status: async () => "unavailable" as const };
    const f = google();
    const logs: string[] = [];
    const res = await handleSendEmailHook(await hookRequest("invite", 1), { env: ENV, guard, fetchImpl: f, log: (l) => logs.push(l) });
    expect(res.status).toBe(200);
    expect(sends(f)).toBe(0);
    expect(logs).toEqual(["[portal-auth-email][ALERT] duplicate: outcome unknown, status unreadable invite"]);
  });

  it("first attempt left no result carries the alert marker and no personal data", async () => {
    const base = memoryGuard();
    const key = await duplicateKey(TOKEN_HASH + "0001", "invite");
    base.claims.set(key, "pending");
    let c = Date.now();
    const f = google();
    const logs: string[] = [];
    const res = await handleSendEmailHook(await hookRequest("invite", 1), {
      env: ENV,
      guard: base,
      fetchImpl: f,
      log: (l) => logs.push(l),
      nowMs: () => c,
      sleep: async (ms: number) => void (c += ms),
    });
    expect(res.status).toBe(200);
    expect(sends(f)).toBe(0);
    expect(logs).toEqual(["[portal-auth-email][ALERT] duplicate: first attempt left no result invite"]);
    expect(logs.join(" ")).not.toContain("client1@example.com");
    expect(logs.join(" ")).not.toContain(TOKEN_HASH);
  });
});
