import { afterEach, describe, expect, it, vi } from "vitest";
import { RateLimiterDO } from "@/lib/rate-limiter-do";
import { fakeState } from "@/test/limiter-namespace";
import { handleSendEmailHook } from "./auth-email-hook";
import { duplicateKey, makeEmailGuard, recipientHash } from "./auth-email-guard-client";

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

function fakeNamespace(opts: { statusDelayMs?: number; statusDelayAfterMs?: number } = {}) {
  const objects = new Map<string, RateLimiterDO>();
  const states = new Map<string, ReturnType<typeof fakeState>>();
  const timeouts: { path: string; ms: number }[] = [];
  const createdAt = Date.now();
  const ns = {
    idFromName: (n: string) => n,
    get: (id: unknown) => {
      const k = String(id);
      if (!objects.has(k)) {
        const st = fakeState();
        states.set(k, st);
        objects.set(k, new RateLimiterDO(st));
      }
      const o = objects.get(k)!;
      return {
        fetch: async (u: string, i?: RequestInit) => {
          const path = new URL(u).pathname;
          timeouts.push({ path, ms: -1 });
          const delayStatus =
            opts.statusDelayMs &&
            path.endsWith("/status") &&
            (opts.statusDelayAfterMs === undefined || Date.now() - createdAt >= opts.statusDelayAfterMs);
          if (delayStatus) {
            await new Promise<void>((resolve, reject) => {
              const t = setTimeout(resolve, opts.statusDelayMs);
              i?.signal?.addEventListener("abort", () => {
                clearTimeout(t);
                reject(new DOMException("timed out", "TimeoutError"));
              });
            });
          }
          return o.fetch(new Request(u, i));
        },
      };
    },
    objects,
    states,
    timeouts,
  };
  return ns;
}

async function sign(id: string, ts: number, body: string) {
  const k = await crypto.subtle.importKey("raw", SECRET_BYTES as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${id}.${ts}.${body}`)));
  return "v1," + btoa(String.fromCharCode(...mac));
}

async function hookRequest(action = "invite") {
  const body = JSON.stringify({
    user: { id: "u1", email: "client@example.com", user_metadata: { first_name: "Jordan" } },
    email_data: { token_hash: TOKEN_HASH, email_action_type: action },
  });
  const id = "msg_" + Math.random().toString(36).slice(2);
  const ts = Math.floor(Date.now() / 1000);
  return new Request("https://grayyachts.com/api/portal/auth/send-email-hook", {
    method: "POST",
    headers: { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": await sign(id, ts, body) },
    body,
  });
}

const hangingRefresh = () =>
  vi.fn(
    (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError")));
      }),
  ) as unknown as typeof fetch;

function google(sendStatus = 200, sendDelayMs = 0) {
  return vi.fn(async (url: string | URL | Request) => {
    if (String(url).includes("oauth2")) return Response.json({ access_token: "ya29.x" });
    if (sendDelayMs) await new Promise((r) => setTimeout(r, sendDelayMs));
    return sendStatus === 200 ? Response.json({ id: "m1" }) : new Response("no", { status: sendStatus });
  }) as unknown as typeof fetch & { mock: { calls: unknown[][] } };
}
const sends = (f: { mock: { calls: unknown[][] } }) => f.mock.calls.filter((c) => String(c[0]).includes("gmail.googleapis.com")).length;

async function statusOf(ns: ReturnType<typeof fakeNamespace>, key: string) {
  const o = ns.objects.get(`portal-email:claim:${key}`);
  if (!o) return "missing";
  const r = await o.fetch(new Request("https://rate-limiter/portal-email/status", { method: "POST", body: "{}" }));
  return ((await r.json()) as { result: string }).result;
}

describe("portal auth email hook through the real guard client and a fake Durable Object", () => {
  afterEach(() => vi.useRealTimers());

  it("duplicate gets 500 when the first attempt fails for certain", async () => {
    const ns = fakeNamespace();
    const guard = makeEmailGuard(ns, () => 800);
    const first = handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: hangingRefresh() });
    await new Promise((r) => setTimeout(r, 1000));
    const f = google();
    const dup = handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: f });
    expect((await first).status).toBe(500);
    expect((await dup).status).toBe(500);
    expect(sends(f)).toBe(0);
    expect(await statusOf(ns, await duplicateKey(TOKEN_HASH, "invite"))).toBe("failed");
  });

  it("duplicate gets 200 and sends nothing when the first attempt succeeds", async () => {
    const ns = fakeNamespace();
    const guard = makeEmailGuard(ns, () => 800);
    const slow = google(200, 1500);
    const first = handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: slow });
    await new Promise((r) => setTimeout(r, 300));
    const f = google();
    const dup = handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: f });
    const fa = await first; const db = await dup;
    expect(fa.status).toBe(200);
    expect(db.status).toBe(200);
    expect(sends(slow)).toBe(1);
    expect(sends(f)).toBe(0);
  });

  it("refunds the cap slot after a definite send failure", async () => {
    const ns = fakeNamespace();
    const guard = makeEmailGuard(ns, () => 800);
    const res = await handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: google(500) });
    expect(res.status).toBe(500);
    expect(capsStamps(ns)).toBe(0);
  });

  it("a slow last status read of a waiting duplicate ends before 4 s", async () => {
    const ns = fakeNamespace({ statusDelayMs: 10_000 });
    const guard = makeEmailGuard(ns, () => 800);
    const first = handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: hangingRefresh() });
    await new Promise((r) => setTimeout(r, 1000));
    const start = Date.now();
    const dup = handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: google() });
    let doneAt: number | null = null;
    void dup.then(() => (doneAt = Date.now()));
    await dup;
    await first;
    expect(doneAt).not.toBeNull();
    expect((await dup).status).toBe(200);
    expect(doneAt! - start).toBeLessThan(2960); // duplicate started 1 s after the first, so before 3.95 s overall
  });
});

function capsStamps(ns: ReturnType<typeof fakeNamespace>): number {
  const st = ns.states.get("portal-email:caps");
  const v = st?.data.get("pe:stamps") as unknown[] | undefined;
  return v ? v.length : 0;
}

async function fakeCapsCount(caps: RateLimiterDO): Promise<number> {
  // Count stamps by filling the recipient cap is not possible after refund; read via repeated allowed calls is destructive,
  // so count through a fresh caps call result instead: one stamp remains only if the failed send was not refunded.
  let n = 1;
  for (;;) {
    const r = await caps.fetch(
      new Request("https://rate-limiter/portal-email/caps", {
        method: "POST",
        body: JSON.stringify({ recipient: "0".repeat(31) + "1", kind: "invite" }),
      }),
    );
    if (!((await r.json()) as { allowed: boolean }).allowed) break;
    n++;
  }
  return 31 - n;
}

describe("waiting duplicate whose status read cannot be read, through the real guard client", () => {
  it("first attempt sent, last status read times out: duplicate answers 200 and exactly one email is sent", async () => {
    const ns = fakeNamespace({ statusDelayMs: 10_000 });
    const guard = makeEmailGuard(ns, () => 800);
    const slow = google(200, 1200);
    const first = handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: slow });
    await new Promise((r) => setTimeout(r, 300));
    const f = google();
    const logs: string[] = [];
    const dup = handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: f, log: (l) => logs.push(l) });
    expect((await first).status).toBe(200);
    const d = await dup;
    expect(d.status).toBe(200);
expect(sends(slow) + sends(f)).toBe(1);
    expect(logs.some((l) => l.includes("outcome unknown, status unreadable"))).toBe(true);
    expect(logs.join(" ")).not.toContain("client@example.com");
    expect(logs.join(" ")).not.toContain(TOKEN_HASH);
  }, 15000);

  it("first attempt failed, status unreadable: duplicate answers 200 and sends nothing (accepted trade-off: no dead link, the person asks for a new link)", async () => {
    const ns = fakeNamespace({ statusDelayMs: 10_000 });
    const guard = makeEmailGuard(ns, () => 800);
    const bad = google(500, 1200);
    const first = handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: bad });
    await new Promise((r) => setTimeout(r, 300));
    const f = google();
    const dup = handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: f });
    expect((await first).status).toBe(500);
    expect((await dup).status).toBe(200);
    expect(sends(f)).toBe(0);
  }, 15000);

  it("guard unavailable on the very first claim still answers 503 and sends nothing", async () => {
    const guard = makeEmailGuard(
      {
        idFromName: (n: string) => n,
        get: () => ({
          fetch: async () => {
            throw new Error("down");
          },
        }),
      },
      () => 800,
    );
    const f = google();
    const res = await handleSendEmailHook(await hookRequest(), { env: ENV, guard, fetchImpl: f });
    expect(res.status).toBe(503);
    expect(sends(f)).toBe(0);
  });
});
