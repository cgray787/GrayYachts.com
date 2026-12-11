import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimiterDO } from "@/lib/rate-limiter-do";
import { brokenLimiterNamespace, fakeLimiterNamespace, fakeState } from "@/test/limiter-namespace";
import { CLAIM_OBJECT_NAME, CLAIM_TTL_S, claimSlot, releaseSlot } from "./claim";
import { BUFFER_MINUTES, SLOT_MINUTES } from "./slots";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));

const SLOT = Date.parse("2026-10-26T17:00:00.000Z");
const MINUTE = 60_000;
const SLOT_MS = SLOT_MINUTES * MINUTE;
const BUFFER_MS = BUFFER_MINUTES * MINUTE;

/** Call the DO's HTTP surface the way claim.ts does. */
function claimVia(limiter: RateLimiterDO, startMs: number, durationMs = SLOT_MS, bufferMs = BUFFER_MS, ttlS = 900) {
  return limiter.fetch(
    new Request("https://rate-limiter/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ startMs, durationMs, bufferMs, ttlS }),
    }),
  );
}

describe("RateLimiterDO slot claims", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-20T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("grants a claim on a free slot", async () => {
    const limiter = new RateLimiterDO(fakeState());
    expect(await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900)).toEqual({ claimed: true });
  });

  it("gives the slot to exactly one of two concurrent claimants", async () => {
    // The whole point of the Durable Object: both requests arrive, both read
    // the store, and only one may win. With a non-atomic store both would.
    const limiter = new RateLimiterDO(fakeState());

    const results = await Promise.all([
      limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900),
      limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900),
    ]);

    expect(results.filter(r => r.claimed)).toHaveLength(1);
    expect(results.filter(r => !r.claimed)).toHaveLength(1);
  });

  it("gives the slot to exactly one of ten concurrent claimants", async () => {
    const limiter = new RateLimiterDO(fakeState());
    const results = await Promise.all(
      Array.from({ length: 10 }, () => limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900)),
    );
    expect(results.filter(r => r.claimed)).toHaveLength(1);
  });

  it("would let both through without the atomic guarantee", async () => {
    // Proves the test above is actually detecting serialization, not just
    // passing because the storage happens to be fast.
    const racy = new RateLimiterDO(fakeState({ serialize: false }));
    const results = await Promise.all([
      racy.claim(SLOT, SLOT_MS, BUFFER_MS, 900),
      racy.claim(SLOT, SLOT_MS, BUFFER_MS, 900),
    ]);
    expect(results.filter(r => r.claimed)).toHaveLength(2);
  });

  it("refuses an overlapping claim", async () => {
    const limiter = new RateLimiterDO(fakeState());
    expect((await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(true);
    // Starts 15 minutes in, so it overlaps the slot itself.
    expect((await limiter.claim(SLOT + 15 * MINUTE, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(false);
  });

  it("refuses an adjacent claim that falls inside the buffer", async () => {
    const limiter = new RateLimiterDO(fakeState());
    await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900);
    // The slot ends at +30 min; the next 30 minute slot starts there, which is
    // inside the 15 minute buffer on each side.
    expect((await limiter.claim(SLOT + SLOT_MS, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(false);
    // And the slot immediately before it.
    expect((await limiter.claim(SLOT - SLOT_MS, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(false);
  });

  it("grants a claim far enough away to clear both buffers", async () => {
    const limiter = new RateLimiterDO(fakeState());
    await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900);
    // Held range is [start-15, start+45). A claim starting at +60 holds
    // [start+45, start+105), which only touches it.
    expect((await limiter.claim(SLOT + 60 * MINUTE, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(true);
    expect((await limiter.claim(SLOT - 60 * MINUTE, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(true);
  });

  it("grants several non-overlapping claims in the same object", async () => {
    const limiter = new RateLimiterDO(fakeState());
    const starts = [SLOT, SLOT + 2 * 3_600_000, SLOT + 4 * 3_600_000];
    for (const start of starts) {
      expect((await limiter.claim(start, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(true);
    }
  });

  it("frees the slot once the claim expires", async () => {
    const limiter = new RateLimiterDO(fakeState());
    expect((await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 60)).claimed).toBe(true);
    expect((await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 60)).claimed).toBe(false);

    vi.advanceTimersByTime(61_000);

    expect((await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 60)).claimed).toBe(true);
  });

  it("frees the slot on release", async () => {
    const limiter = new RateLimiterDO(fakeState());
    await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900);
    expect((await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(false);

    await limiter.release(SLOT);

    expect((await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(true);
  });

  it("ignores a release for a slot it does not hold", async () => {
    const limiter = new RateLimiterDO(fakeState());
    await expect(limiter.release(SLOT)).resolves.toBeUndefined();
  });

  it("arms an alarm just past the claim's expiry", async () => {
    const state = fakeState();
    const limiter = new RateLimiterDO(state);
    await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900);
    expect(state.alarmAt).toBe(Date.now() + 900_000 + 1000);
  });

  it("prunes only the expired claims on alarm, keeping the live ones", async () => {
    // A deleteAll here would release a live claim and reopen a slot that is
    // mid-booking, which is what the rate-limit alarm does and must not.
    const state = fakeState();
    const limiter = new RateLimiterDO(state);
    await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 60); // expires first
    await limiter.claim(SLOT + 4 * 3_600_000, SLOT_MS, BUFFER_MS, 900);

    vi.advanceTimersByTime(61_000);
    await limiter.alarm();

    // The short one is gone...
    expect((await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(true);
    // ...and the long one is still held.
    expect((await limiter.claim(SLOT + 4 * 3_600_000, SLOT_MS, BUFFER_MS, 900)).claimed).toBe(false);
  });

  it("empties itself when the alarm finds no live claims left", async () => {
    const state = fakeState();
    const limiter = new RateLimiterDO(state);
    await limiter.claim(SLOT, SLOT_MS, BUFFER_MS, 60);

    vi.advanceTimersByTime(61_000);
    await limiter.alarm();

    expect(state.data.size).toBe(0);
  });

  it("keeps the rate-limit alarm wiping its object wholesale", async () => {
    // The two modes share the class; a rate-limit object has no claim marker
    // and must still deleteAll, which is what the existing behaviour relies on.
    const state = fakeState();
    const limiter = new RateLimiterDO(state);
    await limiter.reserve(5, 3600);
    expect(state.data.size).toBeGreaterThan(0);

    await limiter.alarm();

    expect(state.data.size).toBe(0);
  });

  it("keeps the default fetch path on reserve, so existing callers are unaffected", async () => {
    const limiter = new RateLimiterDO(fakeState());
    const res = await limiter.fetch(
      new Request("https://rate-limiter/reserve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 2, windowS: 60 }),
      }),
    );
    expect(await res.json()).toMatchObject({ allowed: true, count: 1 });
  });

  it("treats an unknown path as reserve", async () => {
    const limiter = new RateLimiterDO(fakeState());
    const res = await limiter.fetch(
      new Request("https://rate-limiter/something-else", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 2, windowS: 60 }),
      }),
    );
    expect(await res.json()).toMatchObject({ allowed: true });
  });

  it("answers the claim path over fetch", async () => {
    const limiter = new RateLimiterDO(fakeState());
    expect(await (await claimVia(limiter, SLOT)).json()).toEqual({ claimed: true });
    expect(await (await claimVia(limiter, SLOT)).json()).toEqual({ claimed: false });
  });

  it("answers the release path over fetch", async () => {
    const limiter = new RateLimiterDO(fakeState());
    await claimVia(limiter, SLOT);
    const res = await limiter.fetch(
      new Request("https://rate-limiter/release", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ startMs: SLOT }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await (await claimVia(limiter, SLOT)).json()).toEqual({ claimed: true });
  });

  it.each([
    ["a non-numeric start", { startMs: "soon", durationMs: SLOT_MS, bufferMs: 0, ttlS: 900 }],
    ["a zero duration", { startMs: SLOT, durationMs: 0, bufferMs: 0, ttlS: 900 }],
    ["a negative buffer", { startMs: SLOT, durationMs: SLOT_MS, bufferMs: -1, ttlS: 900 }],
    ["a zero TTL", { startMs: SLOT, durationMs: SLOT_MS, bufferMs: 0, ttlS: 0 }],
    ["nothing at all", {}],
  ])("rejects a claim with %s", async (_label, body) => {
    const limiter = new RateLimiterDO(fakeState());
    const res = await limiter.fetch(
      new Request("https://rate-limiter/claim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects a claim body that is not JSON", async () => {
    const limiter = new RateLimiterDO(fakeState());
    const res = await limiter.fetch(
      new Request("https://rate-limiter/claim", { method: "POST", body: "not json" }),
    );
    expect(res.status).toBe(400);
  });
});

describe("claimSlot", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });

  it("claims through the RATE_LIMITER namespace under one fixed object name", async () => {
    const ns = fakeLimiterNamespace();
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);

    const first = await claimSlot(SLOT);
    const second = await claimSlot(SLOT);

    expect(first).toMatchObject({ ok: true, claimed: true, via: "do" });
    expect(second).toMatchObject({ ok: true, claimed: false });
    // One object for every booking, so all requests serialize against each
    // other rather than each getting their own lock.
    expect([...ns.objects.keys()]).toEqual([CLAIM_OBJECT_NAME]);
  });

  it("claims the slot plus the buffer, so an adjacent slot conflicts", async () => {
    const ns = fakeLimiterNamespace();
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);

    expect(await claimSlot(SLOT)).toMatchObject({ ok: true, claimed: true });
    // The slot right after it: held range is [start-15, start+45), and the
    // next slot's own buffered range starts at start+15, so they overlap.
    expect(await claimSlot(SLOT + SLOT_MS)).toMatchObject({ ok: true, claimed: false });
    // And the slot right before it.
    expect(await claimSlot(SLOT - SLOT_MS)).toMatchObject({ ok: true, claimed: false });
  });

  it("releases a claim so the slot can be taken again", async () => {
    const ns = fakeLimiterNamespace();
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);

    await claimSlot(SLOT);
    await releaseSlot(SLOT);

    expect(await claimSlot(SLOT)).toMatchObject({ ok: true, claimed: true });
  });

  it("holds the claim long enough for the calendar write to become visible", () => {
    // iCloud is not read-your-writes consistent, so the claim has to outlive
    // the gap between the PUT and the next free/busy read.
    expect(CLAIM_TTL_S).toBe(15 * 60);
  });

  it("no-ops outside production when there is no Cloudflare context", async () => {
    // `next dev` and unit tests have no Worker, so there is no concurrency to
    // serialize and nothing to lock.
    vi.stubEnv("NODE_ENV", "development");
    vi.mocked(getCloudflareContext).mockRejectedValue(new Error("no context"));

    expect(await claimSlot(SLOT)).toMatchObject({ ok: true, claimed: true, via: "no-context" });
  });

  it("fails closed in production when there is no Cloudflare context", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.mocked(getCloudflareContext).mockRejectedValue(new Error("no context"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await claimSlot(SLOT)).toEqual({ ok: false, via: "no-context" });
  });

  it("fails closed when the RATE_LIMITER binding is missing", async () => {
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: {} } as never);
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await claimSlot(SLOT)).toEqual({ ok: false, via: "no-binding" });
  });

  it("fails closed when the claim store throws", async () => {
    vi.mocked(getCloudflareContext).mockResolvedValue(
      { env: { RATE_LIMITER: brokenLimiterNamespace({ mode: "throw" }) } } as never,
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await claimSlot(SLOT)).toEqual({ ok: false, via: "claim-error" });
  });

  it("fails closed when the claim store answers with an error status", async () => {
    // An HTTP error is not a decision; reading it as one would be a fail-open.
    vi.mocked(getCloudflareContext).mockResolvedValue(
      { env: { RATE_LIMITER: brokenLimiterNamespace({ mode: "error" }) } } as never,
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await claimSlot(SLOT)).toEqual({ ok: false, via: "claim-error" });
  });

  it("fails closed when the claim store answers without a decision", async () => {
    const ns = {
      idFromName: (name: string) => ({ name }),
      get: () => ({ fetch: async () => new Response(JSON.stringify({ nope: true }), { status: 200 }) }),
    };
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await claimSlot(SLOT)).toEqual({ ok: false, via: "claim-error" });
  });

  it("swallows a release failure, because the claim expires anyway", async () => {
    vi.mocked(getCloudflareContext).mockResolvedValue(
      { env: { RATE_LIMITER: brokenLimiterNamespace({ mode: "throw" }) } } as never,
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(releaseSlot(SLOT)).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalled();
  });
});
