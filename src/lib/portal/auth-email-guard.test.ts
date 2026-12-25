import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimiterDO } from "@/lib/rate-limiter-do";
import { fakeState } from "@/test/limiter-namespace";

const rcpt = (n: number) => n.toString(16).padStart(32, "0");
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
    expect(await call(o, "status")).toEqual({ result: "failed" });
    expect(await call(o, "claim")).toEqual({ result: "claimed" });
  });


  it("caps at 30 per hour overall", async () => {
    const o = new RateLimiterDO(fakeState());
    // 20 of each class, so neither class cap is reached before the overall 30.
    for (let i = 0; i < 30; i++) expect((await call(o, "caps", { recipient: rcpt(i), kind: i < 20 ? "invite" : "recovery" })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(99), kind: "invite" })).toEqual({ allowed: false, reason: "hour" });
    vi.advanceTimersByTime(61 * 60_000);
    expect((await call(o, "caps", { recipient: rcpt(99), kind: "invite" })).allowed).toBe(true);
  });

  it("caps at 100 per day overall", async () => {
    const o = new RateLimiterDO(fakeState());
    // 20 per hour, alternating classes each hour, so neither class passes its 20/hour or 70/day share.
    for (let i = 0; i < 100; i++) {
      if (i % 20 === 0 && i > 0) vi.advanceTimersByTime(61 * 60_000);
      expect((await call(o, "caps", { recipient: rcpt(i), kind: Math.floor(i / 20) % 2 === 0 ? "invite" : "recovery" })).allowed).toBe(true);
    }
    vi.advanceTimersByTime(61 * 60_000);
    expect(await call(o, "caps", { recipient: rcpt(500), kind: "invite" })).toEqual({ allowed: false, reason: "day" });
  });

  it("caps one recipient at 5 per hour and allows the next hour", async () => {
    const o = new RateLimiterDO(fakeState());
    for (let i = 0; i < 5; i++) expect((await call(o, "caps", { recipient: rcpt(1), kind: "invite" })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(1), kind: "invite" })).toEqual({ allowed: false, reason: "recipient" });
    expect((await call(o, "caps", { recipient: rcpt(2), kind: "invite" })).allowed).toBe(true);
    vi.advanceTimersByTime(61 * 60_000);
    expect((await call(o, "caps", { recipient: rcpt(1), kind: "invite" })).allowed).toBe(true);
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

const capsNs = () => {
  const objects = new Map<string, RateLimiterDO>();
  return {
    idFromName: (n: string) => n,
    get: (id: unknown) => {
      const k = String(id);
      if (!objects.has(k)) objects.set(k, new RateLimiterDO(fakeState()));
      const o = objects.get(k)!;
      return { fetch: (u: string, i?: RequestInit) => o.fetch(new Request(u, i)) };
    },
  };
};

describe("portal auth email guard: new checks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("gives exactly one of 50 concurrent claims the claim", async () => {
    const o = new RateLimiterDO(fakeState());
    const results = await Promise.all(Array.from({ length: 50 }, () => call(o, "claim")));
    expect(results.filter((r) => r.result === "claimed")).toHaveLength(1);
    expect(results.filter((r) => r.result === "pending")).toHaveLength(49);
  });

  it("limits recovery to 20 per hour but lets invites use the full 30", async () => {
    const o = new RateLimiterDO(fakeState());
    for (let i = 0; i < 20; i++) expect((await call(o, "caps", { recipient: rcpt(i), kind: "recovery" })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(50), kind: "recovery" })).toEqual({ allowed: false, reason: "reset_hour" });
    for (let i = 20; i < 30; i++) expect((await call(o, "caps", { recipient: rcpt(i), kind: "invite" })).allowed).toBe(true);
    expect((await call(o, "caps", { recipient: rcpt(60), kind: "invite" })).allowed).toBe(false);
  });

  it("limits recovery to 70 per day but lets invites and resets together use the full 100", async () => {
    const o = new RateLimiterDO(fakeState());
    for (let i = 0; i < 70; i++) {
      if (i > 0 && i % 20 === 0) vi.advanceTimersByTime(61 * 60_000);
      expect((await call(o, "caps", { recipient: rcpt(i), kind: "recovery" })).allowed).toBe(true);
    }
    vi.advanceTimersByTime(61 * 60_000);
    expect(await call(o, "caps", { recipient: rcpt(90), kind: "recovery" })).toEqual({ allowed: false, reason: "reset_day" });
    // Welcome (invite) now has its own 20 per hour and 70 per day caps too.
    for (let i = 70; i < 90; i++) expect((await call(o, "caps", { recipient: rcpt(i), kind: "invite" })).allowed).toBe(true);
    vi.advanceTimersByTime(61 * 60_000);
    for (let i = 90; i < 100; i++) expect((await call(o, "caps", { recipient: rcpt(i), kind: "invite" })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(501), kind: "invite" })).toEqual({ allowed: false, reason: "day" });
    expect(await call(o, "caps", { recipient: rcpt(502), kind: "recovery" })).toEqual({ allowed: false, reason: "day" });
  });

  it("gives a slot back on refund", async () => {
    const o = new RateLimiterDO(fakeState());
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(String((await call(o, "caps", { recipient: rcpt(1), kind: "recovery" })).id));
    expect((await call(o, "caps", { recipient: rcpt(1), kind: "recovery" })).allowed).toBe(false);
    expect(await call(o, "refund", { recipient: rcpt(1), id: ids[0] })).toEqual({ refunded: true });
    expect((await call(o, "caps", { recipient: rcpt(1), kind: "recovery" })).allowed).toBe(true);
  });

  it("passes the given timeout to each guard call", async () => {
    const seen: (number | undefined)[] = [];
    const ns = capsNs();
    const { makeEmailGuard } = await import("./auth-email-guard-client");
    const spy = {
      idFromName: ns.idFromName,
      get: (id: unknown) => {
        const s = ns.get(id);
        return {
          fetch: (u: string, i?: RequestInit) => {
            seen.push((i?.signal as AbortSignal | undefined) ? 1 : undefined);
            return s.fetch(u, i);
          },
        };
      },
    };
    const g = makeEmailGuard(spy, () => 800);
    expect(await g.claim("k", 250)).toBe("claimed");
    expect(seen).toEqual([1]);
  });
});

// Security follow-up: caps are counted by what the email is (welcome or reset),
// not by the Supabase type, because a new client's first password email
// arrives as a recovery.
describe("portal auth email guard: welcome and reset counted separately", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("reset at its 20 per hour cap does not block a welcome, and welcome keeps only its share of the 30", async () => {
    const o = new RateLimiterDO(fakeState());
    for (let i = 0; i < 20; i++) expect((await call(o, "caps", { recipient: rcpt(i), kind: "reset" })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(50), kind: "reset" })).toEqual({ allowed: false, reason: "reset_hour" });
    for (let i = 20; i < 30; i++) expect((await call(o, "caps", { recipient: rcpt(i), kind: "welcome" })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(60), kind: "welcome" })).toEqual({ allowed: false, reason: "hour" });
  });

  it("welcome at its 20 per hour cap does not block a reset, and welcome cannot pass 20", async () => {
    const o = new RateLimiterDO(fakeState());
    for (let i = 0; i < 20; i++) expect((await call(o, "caps", { recipient: rcpt(i), kind: "welcome" })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(50), kind: "welcome" })).toEqual({ allowed: false, reason: "welcome_hour" });
    expect(await call(o, "caps", { recipient: rcpt(51), kind: "invite" })).toEqual({ allowed: false, reason: "welcome_hour" });
    for (let i = 20; i < 30; i++) expect((await call(o, "caps", { recipient: rcpt(i), kind: "reset" })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(60), kind: "reset" })).toEqual({ allowed: false, reason: "hour" });
  });

  it("caps each class at 70 per day and keeps the overall 100 per day", async () => {
    const o = new RateLimiterDO(fakeState());
    for (let i = 0; i < 70; i++) {
      if (i > 0 && i % 20 === 0) vi.advanceTimersByTime(61 * 60_000);
      expect((await call(o, "caps", { recipient: rcpt(i), kind: "welcome" })).allowed).toBe(true);
    }
    vi.advanceTimersByTime(61 * 60_000);
    expect(await call(o, "caps", { recipient: rcpt(90), kind: "welcome" })).toEqual({ allowed: false, reason: "welcome_day" });
    for (let i = 70; i < 100; i++) {
      if (i > 70 && (i - 70) % 20 === 0) vi.advanceTimersByTime(61 * 60_000);
      expect((await call(o, "caps", { recipient: rcpt(i), kind: "reset" })).allowed).toBe(true);
    }
    vi.advanceTimersByTime(61 * 60_000);
    expect(await call(o, "caps", { recipient: rcpt(500), kind: "reset" })).toEqual({ allowed: false, reason: "day" });
    expect(await call(o, "caps", { recipient: rcpt(501), kind: "welcome" })).toEqual({ allowed: false, reason: "day" });
  });

  it("loads old stored stamps safely: invite counts as welcome, recovery counts as reset", async () => {
    const st = fakeState();
    const o = new RateLimiterDO(st);
    const now = Date.now();
    const old = [
      ...Array.from({ length: 20 }, (_, i) => ({ t: now - 1000, kind: "recovery", recipient: rcpt(i), id: `old-r-${i}` })),
      ...Array.from({ length: 5 }, (_, i) => ({ t: now - 1000, kind: "invite", recipient: rcpt(100 + i), id: `old-i-${i}` })),
    ];
    st.data.set("pe:stamps", old);
    expect(await call(o, "caps", { recipient: rcpt(50), kind: "reset" })).toEqual({ allowed: false, reason: "reset_hour" });
    expect(await call(o, "caps", { recipient: rcpt(51), kind: "recovery" })).toEqual({ allowed: false, reason: "reset_hour" });
    expect((await call(o, "caps", { recipient: rcpt(52), kind: "welcome" })).allowed).toBe(true);
  });

  it("old invite stamps fill the welcome share", async () => {
    const st = fakeState();
    const o = new RateLimiterDO(st);
    const now = Date.now();
    st.data.set(
      "pe:stamps",
      Array.from({ length: 20 }, (_, i) => ({ t: now - 1000, kind: "invite", recipient: rcpt(i), id: `old-i-${i}` })),
    );
    expect(await call(o, "caps", { recipient: rcpt(50), kind: "welcome" })).toEqual({ allowed: false, reason: "welcome_hour" });
    expect((await call(o, "caps", { recipient: rcpt(51), kind: "reset" })).allowed).toBe(true);
  });

  it("refund gives back the right class's slot", async () => {
    const o = new RateLimiterDO(fakeState());
    const welcomeIds: string[] = [];
    for (let i = 0; i < 20; i++) welcomeIds.push(String((await call(o, "caps", { recipient: rcpt(i), kind: "welcome" })).id));
    expect(await call(o, "caps", { recipient: rcpt(50), kind: "welcome" })).toEqual({ allowed: false, reason: "welcome_hour" });
    // Refunding a slot with the wrong recipient changes nothing.
    expect(await call(o, "refund", { recipient: rcpt(99), id: welcomeIds[0] })).toEqual({ refunded: false });
    expect(await call(o, "caps", { recipient: rcpt(50), kind: "welcome" })).toEqual({ allowed: false, reason: "welcome_hour" });
    expect(await call(o, "refund", { recipient: rcpt(0), id: welcomeIds[0] })).toEqual({ refunded: true });
    // The freed slot belongs to welcome, not reset.
    for (let i = 0; i < 9; i++) expect((await call(o, "caps", { recipient: rcpt(200 + i), kind: "reset" })).allowed).toBe(true);
    expect((await call(o, "caps", { recipient: rcpt(50), kind: "welcome" })).allowed).toBe(true);

    const o2 = new RateLimiterDO(fakeState());
    const resetIds: string[] = [];
    for (let i = 0; i < 20; i++) resetIds.push(String((await call(o2, "caps", { recipient: rcpt(i), kind: "reset" })).id));
    expect(await call(o2, "caps", { recipient: rcpt(50), kind: "reset" })).toEqual({ allowed: false, reason: "reset_hour" });
    expect(await call(o2, "refund", { recipient: rcpt(3), id: resetIds[3] })).toEqual({ refunded: true });
    expect((await call(o2, "caps", { recipient: rcpt(50), kind: "reset" })).allowed).toBe(true);
    expect(await call(o2, "caps", { recipient: rcpt(51), kind: "reset" })).toEqual({ allowed: false, reason: "reset_hour" });
  });

  it("keeps 5 per hour per recipient across both classes", async () => {
    const o = new RateLimiterDO(fakeState());
    for (let i = 0; i < 3; i++) expect((await call(o, "caps", { recipient: rcpt(1), kind: "welcome" })).allowed).toBe(true);
    for (let i = 0; i < 2; i++) expect((await call(o, "caps", { recipient: rcpt(1), kind: "reset" })).allowed).toBe(true);
    expect(await call(o, "caps", { recipient: rcpt(1), kind: "reset" })).toEqual({ allowed: false, reason: "recipient" });
    expect(await call(o, "caps", { recipient: rcpt(1), kind: "welcome" })).toEqual({ allowed: false, reason: "recipient" });
  });
});
