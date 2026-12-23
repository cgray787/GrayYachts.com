import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimiterDO } from "@/lib/rate-limiter-do";
import { fakeState } from "@/test/limiter-namespace";

async function call(obj: RateLimiterDO, path: string, body: unknown = {}) {
  const res = await obj.fetch(
    new Request(`https://rate-limiter/portal-email/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return (await res.json()) as Record<string, unknown>;
}

describe("portal auth email guard in the Durable Object", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T10:09:30Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("claims once, reports pending, then sent after finish", async () => {
    const o = new RateLimiterDO(fakeState());
    expect(await call(o, "claim")).toEqual({ result: "claimed" });
    expect(await call(o, "claim")).toEqual({ result: "pending" });
    await call(o, "finish");
    expect(await call(o, "claim")).toEqual({ result: "sent" });
  });

  it("refuses a replay across a 10 minute boundary within 15 minutes", async () => {
    const o = new RateLimiterDO(fakeState());
    await call(o, "claim");
    await call(o, "finish");
    vi.advanceTimersByTime(60_000); // 10:10:30, past the fixed 10 minute window
    expect(await call(o, "claim")).toEqual({ result: "sent" });
    vi.advanceTimersByTime(13 * 60_000); // 14 minutes after the claim
    expect(await call(o, "claim")).toEqual({ result: "sent" });
    vi.advanceTimersByTime(2 * 60_000); // 16 minutes after the claim
    expect(await call(o, "claim")).toEqual({ result: "claimed" });
  });

  it("lets a retry claim again after release", async () => {
    const o = new RateLimiterDO(fakeState());
    await call(o, "claim");
    await call(o, "release");
    expect(await call(o, "status")).toEqual({ result: "none" });
    expect(await call(o, "claim")).toEqual({ result: "claimed" });
  });

  const rcpt = (n: number) => n.toString(16).padStart(32, "0");

  it("caps at 30 per hour overall", async () => {
    const o = new RateLimiterDO(fakeState());
    for (let i = 0; i < 30; i++) expect((await call(o, "caps", { recipient: rcpt(i) })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(99) })).toEqual({ allowed: false, reason: "hour" });
    vi.advanceTimersByTime(61 * 60_000);
    expect((await call(o, "caps", { recipient: rcpt(99) })).allowed).toBe(true);
  });

  it("caps at 100 per day overall", async () => {
    const o = new RateLimiterDO(fakeState());
    for (let i = 0; i < 100; i++) {
      if (i % 25 === 0 && i > 0) vi.advanceTimersByTime(61 * 60_000);
      expect((await call(o, "caps", { recipient: rcpt(i) })).allowed).toBe(true);
    }
    vi.advanceTimersByTime(61 * 60_000);
    expect(await call(o, "caps", { recipient: rcpt(500) })).toEqual({ allowed: false, reason: "day" });
  });

  it("caps one recipient at 5 per hour and allows the next hour", async () => {
    const o = new RateLimiterDO(fakeState());
    for (let i = 0; i < 5; i++) expect((await call(o, "caps", { recipient: rcpt(1) })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(1) })).toEqual({ allowed: false, reason: "recipient" });
    expect((await call(o, "caps", { recipient: rcpt(2) })).allowed).toBe(true);
    vi.advanceTimersByTime(61 * 60_000);
    expect((await call(o, "caps", { recipient: rcpt(1) })).allowed).toBe(true);
  });

  it("leaves the existing reserve and booking claim paths working", async () => {
    const o = new RateLimiterDO(fakeState());
    const r = await o.fetch(
      new Request("https://rate-limiter/reserve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 1, windowS: 600 }),
      }),
    );
    expect(r.status).toBe(200);
    expect(await o.claim(1_800_000_000_000, 60_000, 0, 900)).toEqual({ claimed: true });
  });
});
