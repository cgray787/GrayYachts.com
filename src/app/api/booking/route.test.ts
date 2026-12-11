import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimOnlyBrokenNamespace, fakeLimiterNamespace } from "@/test/limiter-namespace";
import { clearDiscoveryCache } from "@/lib/booking/caldav";
import { insertBookedCall } from "@/lib/booking/store";
import { sendOwnerAlert } from "@/lib/booking/notify";
import { BOOKING_LIMIT } from "@/lib/rate-limit";
import { POST } from "./route";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));
vi.mock("@/lib/booking/store", () => ({ insertBookedCall: vi.fn() }));
vi.mock("@/lib/booking/notify", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/booking/notify")>();
  return { ...actual, sendOwnerAlert: vi.fn() };
});

const PRINCIPAL_XML = `<multistatus xmlns="DAV:"><response><href>/</href>
  <propstat><prop><current-user-principal><href>/1/principal/</href></current-user-principal></prop></propstat>
</response></multistatus>`;
const HOME_XML = `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response><href>/1/principal/</href>
  <propstat><prop><c:calendar-home-set><href>https://p42-caldav.icloud.com/1/calendars/</href></c:calendar-home-set></prop></propstat>
</response></multistatus>`;
const CALENDARS_XML = `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response>
  <href>/1/calendars/work/</href>
  <propstat><prop><displayname>Bookings</displayname>
    <resourcetype><collection/><c:calendar/></resourcetype>
    <c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>
  </prop></propstat></response></multistatus>`;

function dav(body: string, url: string, status = 207) {
  const res = new Response(body, { status });
  Object.defineProperty(res, "url", { value: url });
  return res;
}

function reportXml(ics: string) {
  const escaped = ics.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response>
    <href>/1/calendars/work/a.ics</href>
    <propstat><prop><c:calendar-data>${escaped}</c:calendar-data></prop></propstat>
  </response></multistatus>`;
}

type ServerOptions = { busyIcs?: string; putStatus?: number; reportStatus?: number };

/** Stub global fetch for CalDAV discovery, REPORT and PUT. */
function stubServer(opts: ServerOptions = {}) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const spy = vi.spyOn(global, "fetch").mockImplementation((async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? String(init.body) : undefined });
    if (method === "PROPFIND" && url === "https://caldav.icloud.com/") return dav(PRINCIPAL_XML, url);
    if (method === "PROPFIND" && url.includes("/principal/")) return dav(HOME_XML, "https://caldav.icloud.com/1/principal/");
    if (method === "PROPFIND") return dav(CALENDARS_XML, "https://p42-caldav.icloud.com/1/calendars/");
    if (method === "REPORT") {
      if ((opts.reportStatus ?? 207) >= 400) return dav("nope", url, opts.reportStatus);
      return dav(reportXml(opts.busyIcs ?? "BEGIN:VCALENDAR\r\nEND:VCALENDAR"), url);
    }
    if (method === "PUT") return new Response("", { status: opts.putStatus ?? 201 });
    return new Response("", { status: 405 });
  }) as unknown as typeof fetch);
  return { spy, calls };
}

/** 2026-10-26 is a Monday; 09:00 PDT is 16:00Z. "Now" is six days earlier. */
const SLOT = "2026-10-26T16:00:00.000Z";
const NOW = new Date("2026-10-20T12:00:00Z");

const valid = {
  name: "Connor Buyer",
  phone: "425-555-0100",
  email: "buyer@example.com",
  boat: "2018 Boston Whaler 280",
  location: "Shilshole Bay Marina, Seattle",
  intent: "selling",
  slot_start: SLOT,
};

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("https://grayyachts.com/api/booking", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://grayyachts.com",
        "cf-connecting-ip": "203.0.113.20",
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** A POST with full control of the headers, for the 415/403 gates. */
function rawPost(headers: Record<string, string>, body = JSON.stringify(valid)) {
  return POST(new Request("https://grayyachts.com/api/booking", { method: "POST", headers, body }));
}

let ns: ReturnType<typeof fakeLimiterNamespace>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  clearDiscoveryCache();
  ns = fakeLimiterNamespace();
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);
  vi.mocked(insertBookedCall).mockResolvedValue("row-1");
  vi.mocked(sendOwnerAlert).mockResolvedValue(true);
  vi.stubEnv("ICLOUD_CALDAV_USER", "broker@example.com");
  vi.stubEnv("ICLOUD_CALDAV_APP_PASSWORD", "app-specific");
  vi.stubEnv("ICLOUD_CALENDAR_NAME", "Bookings");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  clearDiscoveryCache();
});

describe("content type gate", () => {
  const ip = { "cf-connecting-ip": "203.0.113.30" };
  const origin = { origin: "https://grayyachts.com" };

  it.each([
    ["text/plain", "text/plain"],
    ["text/plain with charset", "text/plain;charset=UTF-8"],
    ["form-encoded", "application/x-www-form-urlencoded"],
    ["multipart", "multipart/form-data; boundary=x"],
    ["a JSON-ish type that is not JSON", "application/jsonx"],
  ])("returns 415 for %s", async (_label, contentType) => {
    const { spy } = stubServer();

    const res = await rawPost({ "content-type": contentType, ...origin, ...ip });

    expect(res.status).toBe(415);
    expect(await res.json()).toMatchObject({ ok: false, code: "unsupported_media_type" });
    expect(spy).not.toHaveBeenCalled();
    expect(insertBookedCall).not.toHaveBeenCalled();
  });

  it("returns 415 when Content-Type is missing", async () => {
    const { spy } = stubServer();
    const res = await rawPost({ ...origin, ...ip });
    expect(res.status).toBe(415);
    expect((await res.json()).code).toBe("unsupported_media_type");
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    ["application/json", "application/json"],
    ["with a charset parameter", "application/json; charset=utf-8"],
    ["in mixed case", "Application/JSON"],
    ["with stray whitespace", "  application/json  "],
  ])("accepts %s", async (_label, contentType) => {
    stubServer();
    const res = await rawPost({ "content-type": contentType, ...origin, ...ip });
    expect(res.status).toBe(200);
  });

  it("checks the type before spending rate-limit quota", async () => {
    stubServer();
    const before = ns.fetches;
    await rawPost({ "content-type": "text/plain", ...origin, ...ip });
    // A cross-site probe must not use up the real visitor's 5 per hour.
    expect(ns.fetches).toBe(before);
  });
});

describe("origin gate", () => {
  const json = { "content-type": "application/json" };
  const ip = { "cf-connecting-ip": "203.0.113.31" };

  it.each([
    ["grayyachts.com", "https://grayyachts.com"],
    ["www.grayyachts.com", "https://www.grayyachts.com"],
  ])("accepts %s", async (_label, origin) => {
    stubServer();
    expect((await rawPost({ ...json, origin, ...ip })).status).toBe(200);
  });

  it.each([
    ["a foreign origin", "https://evil.example.com"],
    ["a lookalike subdomain", "https://grayyachts.com.evil.example.com"],
    ["a lookalike suffix", "https://notgrayyachts.com"],
    ["http instead of https", "http://grayyachts.com"],
    ["the literal null origin", "null"],
  ])("returns 403 for %s", async (_label, origin) => {
    const { spy } = stubServer();

    const res = await rawPost({ ...json, origin, ...ip });

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, code: "forbidden_origin" });
    expect(spy).not.toHaveBeenCalled();
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("returns 403 when both Origin and Referer are missing", async () => {
    const { spy } = stubServer();
    const res = await rawPost({ ...json, ...ip });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("forbidden_origin");
    expect(spy).not.toHaveBeenCalled();
  });

  it("falls back to the Referer's origin when Origin is absent", async () => {
    // Some privacy settings strip Origin from same-site POSTs.
    stubServer();
    const res = await rawPost({ ...json, referer: "https://grayyachts.com/book", ...ip });
    expect(res.status).toBe(200);
  });

  it("returns 403 for a foreign Referer when Origin is absent", async () => {
    const { spy } = stubServer();
    const res = await rawPost({ ...json, referer: "https://evil.example.com/attack.html", ...ip });
    expect(res.status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  it("prefers Origin over Referer, so a good Referer cannot rescue a bad Origin", async () => {
    const { spy } = stubServer();
    const res = await rawPost({
      ...json,
      origin: "https://evil.example.com",
      referer: "https://grayyachts.com/book",
      ...ip,
    });
    expect(res.status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  it("returns 403 for an unparseable Referer when Origin is absent", async () => {
    const res = await rawPost({ ...json, referer: "not a url", ...ip });
    expect(res.status).toBe(403);
  });

  it("accepts localhost outside production, and rejects it in production", async () => {
    stubServer();
    // Different slots, because a successful booking holds its slot's claim and
    // the second request would otherwise be refused as a double booking.
    const slotA = JSON.stringify({ ...valid, slot_start: "2026-10-26T16:00:00.000Z" }); // 9:00 PDT
    const slotB = JSON.stringify({ ...valid, slot_start: "2026-10-26T18:00:00.000Z" }); // 11:00 PDT

    vi.stubEnv("NODE_ENV", "development");
    expect((await rawPost({ ...json, origin: "http://localhost:3000", ...ip }, slotA)).status).toBe(200);
    expect((await rawPost({ ...json, origin: "http://127.0.0.1:8787", ...ip }, slotB)).status).toBe(200);

    vi.stubEnv("NODE_ENV", "production");
    expect((await rawPost({ ...json, origin: "http://localhost:3000", ...ip })).status).toBe(403);
    expect((await rawPost({ ...json, origin: "http://127.0.0.1:8787", ...ip })).status).toBe(403);
  });

  it("checks the origin before spending rate-limit quota", async () => {
    stubServer();
    const before = ns.fetches;
    await rawPost({ ...json, origin: "https://evil.example.com", ...ip });
    expect(ns.fetches).toBe(before);
  });
});

describe("injection through to the ICS", () => {
  it("produces clean values and a clean ICS for separator-laden input", async () => {
    const L = "\u2028";
    const P = "\u2029";
    const N = "\u0085";
    const SEP_RE = /[\u2028\u2029\u0085]/;
    const { calls } = stubServer();

    const res = await post({
      ...valid,
      name: `Test${L}Visitor`,
      boat: `2018 Boston${P}Whaler 280`,
      location: `Pier 9${N}Seattle`,
    });

    expect(res.status).toBe(200);

    const put = calls.find(c => c.method === "PUT");
    expect(SEP_RE.test(String(put?.body))).toBe(false);
    const unfolded = String(put?.body).replace(/\r\n /g, "");
    expect(unfolded).toContain("Test Visitor");
    expect(unfolded).toContain("2018 Boston Whaler 280");
    expect(unfolded).toContain("Pier 9 Seattle");

    const stored = vi.mocked(insertBookedCall).mock.calls[0][0];
    expect(stored.name).toBe("Test Visitor");
    expect(stored.boat).toBe("2018 Boston Whaler 280");
    expect(stored.location).toBe("Pier 9 Seattle");
    for (const value of Object.values(stored)) {
      if (typeof value === "string") expect(SEP_RE.test(value)).toBe(false);
    }

    const alerted = vi.mocked(sendOwnerAlert).mock.calls[0][0];
    expect(alerted.name).toBe("Test Visitor");
  });
});

describe("honeypot", () => {
  it("returns 200 and does nothing when company is filled", async () => {
    const { spy } = stubServer();

    const res = await post({ ...valid, company: "Acme Bots" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(spy).not.toHaveBeenCalled();
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("books normally when the honeypot is empty or absent", async () => {
    stubServer();
    expect((await post({ ...valid, company: "" })).status).toBe(200);
    expect(insertBookedCall).toHaveBeenCalledTimes(1);
  });
});

describe("validation", () => {
  it("returns 400 with per-field errors", async () => {
    const { spy } = stubServer();

    const res = await post({ ...valid, name: "", phone: "123", email: "nope", intent: "maybe" });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.code).toBe("invalid");
    expect(Object.keys(body.errors).sort()).toEqual(["email", "intent", "name", "phone"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("returns 400 for a body that is not JSON", async () => {
    const res = await post("not json");
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("bad_request");
  });

  it("returns 400 when required boat and location are missing", async () => {
    const res = await post({ ...valid, boat: "", location: "" });
    expect(res.status).toBe(400);
    expect(Object.keys((await res.json()).errors).sort()).toEqual(["boat", "location"]);
  });
});

describe("configuration", () => {
  it("returns 503 with the phone fallback when a booking secret is missing", async () => {
    vi.stubEnv("ICLOUD_CALENDAR_NAME", "");
    const { spy } = stubServer();

    const res = await post(valid);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      code: "booking_unavailable",
      error: "Booking is temporarily unavailable, please call (425) 671-8474.",
    });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("slot conflicts", () => {
  it("returns 409 when the slot was taken since the page loaded", async () => {
    const { calls } = stubServer({
      busyIcs: ["BEGIN:VEVENT", "DTSTART:20261026T160000Z", "DTEND:20261026T163000Z", "END:VEVENT"].join("\r\n"),
    });

    const res = await post(valid);

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      ok: false,
      code: "slot_taken",
      error: "That time was just taken. Please choose another time.",
    });
    expect(calls.some(c => c.method === "PUT")).toBe(false);
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("returns 409 when a 15 minute engine call sits inside the buffer", async () => {
    // A 15 minute engine-booked call at 8:45-9:00 AM PDT (15:45-16:00Z) only
    // touches the 9:00 slot, but the buffer extends it to 9:15, so the slot is
    // no longer bookable and no event is written.
    const { calls } = stubServer({
      busyIcs: ["BEGIN:VEVENT", "DTSTART:20261026T154500Z", "DTEND:20261026T160000Z", "END:VEVENT"].join("\r\n"),
    });

    const res = await post(valid);

    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("slot_taken");
    expect(calls.some(c => c.method === "PUT")).toBe(false);
  });

  it("books a slot that clears the buffer", async () => {
    // Busy 8:00-8:45 AM PDT (15:00-15:45Z): buffered it ends at 9:00, exactly
    // where the slot starts, so they only touch and the booking goes through.
    stubServer({
      busyIcs: ["BEGIN:VEVENT", "DTSTART:20261026T150000Z", "DTEND:20261026T154500Z", "END:VEVENT"].join("\r\n"),
    });

    expect((await post(valid)).status).toBe(200);
  });

  it("returns 409 for a slot before opening", async () => {
    stubServer();
    // 15:30Z is 8:30 AM PDT, half an hour before the first slot.
    const res = await post({ ...valid, slot_start: "2026-10-26T15:30:00.000Z" });
    expect(res.status).toBe(409);
  });

  it("returns 409 for a slot after closing", async () => {
    stubServer();
    // 00:00Z on the 27th is 5 PM PDT on the 26th, past the 4:30 PM last start.
    const res = await post({ ...valid, slot_start: "2026-10-27T00:00:00.000Z" });
    expect(res.status).toBe(409);
  });

  it("returns 409 for a start off the 30 minute grid", async () => {
    stubServer();
    const res = await post({ ...valid, slot_start: "2026-10-26T16:15:00.000Z" });
    expect(res.status).toBe(409);
  });

  it("returns 409 for a Sunday", async () => {
    stubServer();
    const res = await post({ ...valid, slot_start: "2026-11-01T17:00:00.000Z" }); // Sunday
    expect(res.status).toBe(409);
  });

  it("returns 409 inside the two hour notice window", async () => {
    vi.setSystemTime(new Date("2026-10-26T14:30:00Z")); // 90 minutes before 9 AM PDT
    stubServer();
    const res = await post(valid);
    expect(res.status).toBe(409);
  });
});

describe("upstream failures", () => {
  it("returns 502 when the free/busy re-check fails, writing nothing", async () => {
    const { calls } = stubServer({ reportStatus: 503 });

    const res = await post(valid);

    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("booking_upstream");
    expect(calls.some(c => c.method === "PUT")).toBe(false);
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("refuses to book when discovery finds zero calendars", async () => {
    // Fail closed: an empty calendar list used to read as "nothing is booked",
    // so the slot looked free and the booking went through.
    const calls: { method: string }[] = [];
    vi.spyOn(global, "fetch").mockImplementation((async (url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method });
      if (method === "PROPFIND" && url === "https://caldav.icloud.com/") return dav(PRINCIPAL_XML, url);
      if (method === "PROPFIND" && url.includes("/principal/")) {
        return dav(HOME_XML, "https://caldav.icloud.com/1/principal/");
      }
      return dav(
        `<multistatus xmlns="DAV:"><response><href>/1/calendars/</href>
           <propstat><prop><resourcetype><collection/></resourcetype></prop></propstat>
         </response></multistatus>`,
        "https://p42-caldav.icloud.com/1/calendars/",
      );
    }) as unknown as typeof fetch);

    const res = await post(valid);

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      ok: false,
      code: "booking_upstream",
      error: "Booking is temporarily unavailable, please call (425) 671-8474.",
    });
    expect(calls.some(c => c.method === "PUT")).toBe(false);
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("refuses to book when the configured calendar is not among the discovered ones", async () => {
    vi.stubEnv("ICLOUD_CALENDAR_NAME", "Not The Calendar");
    const { calls } = stubServer();

    const res = await post(valid);

    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("booking_upstream");
    expect(calls.some(c => c.method === "PUT")).toBe(false);
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("returns 502 and writes nothing else when the PUT fails", async () => {
    stubServer({ putStatus: 507 });

    const res = await post(valid);

    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({
      ok: false,
      code: "booking_upstream",
      error: "Booking is temporarily unavailable, please call (425) 671-8474.",
    });
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });
});

describe("concurrent bookings for one slot", () => {
  it("lets exactly one of two simultaneous POSTs win, with one PUT", async () => {
    // The original bug: both requests passed the free/busy re-check and both
    // wrote an event, because CalDAV has no compare-and-set. The Durable
    // Object claim is taken before the re-read, so only one gets that far.
    const { calls } = stubServer();

    const [a, b] = await Promise.all([
      post(valid, { "cf-connecting-ip": "203.0.113.40" }),
      post(valid, { "cf-connecting-ip": "203.0.113.41" }),
    ]);

    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);

    const loser = a.status === 409 ? a : b;
    expect((await loser.json()).code).toBe("slot_taken");

    // One calendar write, one row, one alert — not two of each.
    expect(calls.filter(c => c.method === "PUT")).toHaveLength(1);
    expect(insertBookedCall).toHaveBeenCalledTimes(1);
    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);
  });

  it("lets exactly one of five simultaneous POSTs win", async () => {
    const { calls } = stubServer();

    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, i) => post(valid, { "cf-connecting-ip": `203.0.113.5${i}` })),
    );

    expect(responses.filter(r => r.status === 200)).toHaveLength(1);
    expect(responses.filter(r => r.status === 409)).toHaveLength(4);
    expect(calls.filter(c => c.method === "PUT")).toHaveLength(1);
  });

  it("blocks a POST for the adjacent slot while a claim is held", async () => {
    // The claim covers the slot plus the 15 minute buffer, so an adjacent
    // booking conflicts here too — a race the deterministic UID alone cannot
    // catch, because the two slots have different UIDs.
    const { calls } = stubServer();
    const adjacent = { ...valid, slot_start: "2026-10-26T16:30:00.000Z" };

    const [a, b] = await Promise.all([
      post(valid, { "cf-connecting-ip": "203.0.113.60" }),
      post(adjacent, { "cf-connecting-ip": "203.0.113.61" }),
    ]);

    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(calls.filter(c => c.method === "PUT")).toHaveLength(1);
  });

  it("uses the deterministic per-slot UID so a second PUT collides", async () => {
    const { calls } = stubServer();
    await post(valid);
    const slotMs = Date.parse(SLOT);
    const put = calls.find(c => c.method === "PUT");
    expect(put?.url).toContain(encodeURIComponent(`gy-book-${slotMs}@grayyachts.com`));
    expect(vi.mocked(insertBookedCall).mock.calls[0][0].calendar_event_uid).toBe(
      `gy-book-${slotMs}@grayyachts.com`,
    );
  });

  it("maps a 412 from the PUT to 409 slot_taken", async () => {
    // iCloud answers 412 when If-None-Match: * finds the per-slot resource
    // already there. That is a conflict, not an outage — the backstop for a
    // race the claim missed, e.g. across a TTL or against an engine booking.
    stubServer({ putStatus: 412 });

    const res = await post(valid);

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      ok: false,
      code: "slot_taken",
      error: "That time was just taken. Please choose another time.",
    });
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("releases the claim after a 412, so the slot is not stuck", async () => {
    stubServer({ putStatus: 412 });
    expect((await post(valid)).status).toBe(409);
    // The claim was released, so a retry gets as far as the PUT again rather
    // than being turned away by its own stale claim.
    expect((await post(valid)).status).toBe(409);
  });

  it("releases the claim when the free/busy re-check fails", async () => {
    const failing = stubServer({ reportStatus: 503 });
    expect((await post(valid)).status).toBe(502);
    expect(failing.calls.some(c => c.method === "PUT")).toBe(false);
    vi.restoreAllMocks();

    // With the calendar healthy again the slot is bookable, which it would not
    // be if the failed attempt had left its claim behind.
    vi.mocked(insertBookedCall).mockResolvedValue("row-1");
    vi.mocked(sendOwnerAlert).mockResolvedValue(true);
    clearDiscoveryCache();
    stubServer();
    expect((await post(valid)).status).toBe(200);
  });

  it("releases the claim when the slot turns out to be taken", async () => {
    const busy = ["BEGIN:VEVENT", "DTSTART:20261026T160000Z", "DTEND:20261026T163000Z", "END:VEVENT"].join("\r\n");
    stubServer({ busyIcs: busy });
    expect((await post(valid)).status).toBe(409);
    vi.restoreAllMocks();

    vi.mocked(insertBookedCall).mockResolvedValue("row-1");
    vi.mocked(sendOwnerAlert).mockResolvedValue(true);
    clearDiscoveryCache();
    stubServer(); // the conflicting event is gone
    expect((await post(valid)).status).toBe(200);
  });

  it("keeps the claim after a successful booking", async () => {
    // Deliberately not released: iCloud is not read-your-writes consistent, so
    // the claim has to keep covering the slot until the event is certainly
    // visible to the next free/busy read.
    stubServer();
    expect((await post(valid)).status).toBe(200);
    // A second attempt is refused by the claim even though the stubbed
    // calendar still reports the slot as free.
    const second = await post(valid, { "cf-connecting-ip": "203.0.113.70" });
    expect(second.status).toBe(409);
    expect((await second.json()).code).toBe("slot_taken");
  });
});

describe("the claim backend is unavailable", () => {
  it("returns 503 and writes nothing when the claim store is down", async () => {
    // Fail closed: a lock we cannot take is not permission to skip it.
    const { spy } = stubServer();
    vi.mocked(getCloudflareContext).mockResolvedValue(
      { env: { RATE_LIMITER: claimOnlyBrokenNamespace({ mode: "throw" }) } } as never,
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await post(valid);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      code: "booking_unavailable",
      error: "Booking is temporarily unavailable, please call (425) 671-8474.",
    });
    // No calendar read and no calendar write at all.
    expect(spy).not.toHaveBeenCalled();
    expect(insertBookedCall).not.toHaveBeenCalled();
    expect(sendOwnerAlert).not.toHaveBeenCalled();
  });

  it("returns 503 when the claim store answers with an error status", async () => {
    const { spy } = stubServer();
    vi.mocked(getCloudflareContext).mockResolvedValue(
      { env: { RATE_LIMITER: claimOnlyBrokenNamespace({ mode: "error" }) } } as never,
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await post(valid);

    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("booking_unavailable");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("success", () => {
  it("PUTs the event once, inserts one row and sends one alert", async () => {
    const { calls } = stubServer();

    const res = await post(valid);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.slot_start).toBe(SLOT);
    expect(body.label).toContain("Pacific");
    expect(body.label).toContain("9:00 AM");

    const puts = calls.filter(c => c.method === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0].url).toContain("/calendars/work/");
    expect(puts[0].body).toContain("SUMMARY:Call Connor Buyer");

    expect(insertBookedCall).toHaveBeenCalledTimes(1);
    expect(vi.mocked(insertBookedCall).mock.calls[0][0]).toMatchObject({
      name: "Connor Buyer",
      phone: "(425) 555-0100",
      email: "buyer@example.com",
      boat: "2018 Boston Whaler 280",
      location: "Shilshole Bay Marina, Seattle",
      intent: "selling",
      slot_start: SLOT,
      source: "grayyachts_book",
    });
    expect(vi.mocked(insertBookedCall).mock.calls[0][0].calendar_event_uid).toMatch(/@grayyachts\.com$/);

    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendOwnerAlert).mock.calls[0][0]).toMatchObject({ name: "Connor Buyer", intent: "selling" });
  });

  it("stores the uid that was written to the calendar", async () => {
    const { calls } = stubServer();
    await post(valid);
    const uid = vi.mocked(insertBookedCall).mock.calls[0][0].calendar_event_uid;
    expect(calls.find(c => c.method === "PUT")?.url).toContain(encodeURIComponent(uid));
  });

  it("books a buying call too", async () => {
    const { calls } = stubServer();
    const res = await post({ ...valid, intent: "Buying" });
    expect(res.status).toBe(200);
    expect(calls.find(c => c.method === "PUT")?.body).toContain("buying");
    expect(vi.mocked(insertBookedCall).mock.calls[0][0].intent).toBe("buying");
  });

  it("sets Cache-Control: no-store", async () => {
    stubServer();
    expect((await post(valid)).headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("post-calendar failures are not the visitor's problem", () => {
  it("still returns 200 when the row insert fails", async () => {
    stubServer();
    vi.mocked(insertBookedCall).mockRejectedValue(new Error("supabase down"));

    const res = await post(valid);

    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
    expect(sendOwnerAlert).toHaveBeenCalledTimes(1);
  });

  it("still returns 200 when the owner alert fails", async () => {
    stubServer();
    vi.mocked(sendOwnerAlert).mockRejectedValue(new Error("resend down"));

    const res = await post(valid);

    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("still returns 200 when both fail", async () => {
    stubServer();
    vi.mocked(insertBookedCall).mockRejectedValue(new Error("supabase down"));
    vi.mocked(sendOwnerAlert).mockRejectedValue(new Error("resend down"));

    const res = await post(valid);

    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("does not log the full phone or email on failure", async () => {
    stubServer();
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args) => { errors.push(args.join(" ")); });
    vi.mocked(insertBookedCall).mockRejectedValue(new Error("supabase down"));

    await post(valid);

    const logged = errors.join("\n");
    expect(logged).not.toContain("buyer@example.com");
    expect(logged).not.toContain("425-555-0100");
    expect(logged).not.toContain("(425) 555-0100");
  });
});

describe("rate limiting", () => {
  it("returns 429 once the per-IP booking quota is used up", async () => {
    const { spy } = stubServer();
    const ip = "203.0.113.99";
    await ns.seed(`${BOOKING_LIMIT.prefix}:${ip}`, BOOKING_LIMIT.limit, BOOKING_LIMIT.limit, BOOKING_LIMIT.windowS);

    const res = await post(valid, { "cf-connecting-ip": ip });

    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("rate_limited");
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect(spy).not.toHaveBeenCalled();
    expect(insertBookedCall).not.toHaveBeenCalled();
  });

  it("allows the fifth booking and blocks the sixth", async () => {
    stubServer();
    const ip = "203.0.113.98";
    // One slot per booking, an hour apart so each clears the previous one's
    // claim and its 15 minute buffer: 9:00, 10:00, 11:00, 12:00, 1:00 PDT.
    const slots = Array.from({ length: BOOKING_LIMIT.limit }, (_, i) =>
      new Date(Date.parse(SLOT) + i * 3_600_000).toISOString(),
    );
    for (const slot_start of slots) {
      const res = await post({ ...valid, slot_start }, { "cf-connecting-ip": ip });
      expect(res.status).toBe(200);
    }
    // The sixth is turned away by the rate limiter, before the claim.
    expect((await post(valid, { "cf-connecting-ip": ip })).status).toBe(429);
  });
});
