import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { clearDiscoveryCache } from "@/lib/booking/caldav";
import { AVAILABILITY_LIMIT } from "@/lib/rate-limit";
import { GET } from "./route";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));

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

/** Stub global fetch so discovery works and REPORT returns `ics`. */
function stubCalDav({ ics = "BEGIN:VCALENDAR\r\nEND:VCALENDAR", reportStatus = 207 } = {}) {
  return vi.spyOn(global, "fetch").mockImplementation((async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "PROPFIND" && url === "https://caldav.icloud.com/") return dav(PRINCIPAL_XML, url);
    if (method === "PROPFIND" && url.includes("/principal/")) return dav(HOME_XML, "https://caldav.icloud.com/1/principal/");
    if (method === "PROPFIND") return dav(CALENDARS_XML, "https://p42-caldav.icloud.com/1/calendars/");
    if (method === "REPORT") {
      if (reportStatus >= 400) return dav("upstream exploded", url, reportStatus);
      return dav(reportXml(ics), url);
    }
    return new Response("", { status: 405 });
  }) as unknown as typeof fetch);
}

const url = (from: string, to: string) =>
  `https://grayyachts.com/api/booking/availability?from=${from}&to=${to}`;

function get(from: string, to: string, headers: Record<string, string> = {}) {
  return GET(new Request(url(from, to), { headers: { "cf-connecting-ip": "203.0.113.10", ...headers } }));
}

/** A weekday far enough out that the 2 hour notice never trims it. */
const DAY = "2026-10-26"; // Monday
const NOW = new Date("2026-10-20T12:00:00Z");

let ns: ReturnType<typeof fakeLimiterNamespace>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  clearDiscoveryCache();
  ns = fakeLimiterNamespace();
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);
  vi.stubEnv("ICLOUD_CALDAV_USER", "broker@example.com");
  vi.stubEnv("ICLOUD_CALDAV_APP_PASSWORD", "app-specific");
  vi.stubEnv("ICLOUD_CALENDAR_NAME", "Bookings");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  clearDiscoveryCache();
});

describe("configuration", () => {
  it("returns 503 with the phone fallback when a booking secret is missing", async () => {
    vi.stubEnv("ICLOUD_CALDAV_APP_PASSWORD", "");
    const fetchSpy = stubCalDav();

    const res = await get(DAY, DAY);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      ok: false,
      code: "booking_unavailable",
      error: "Booking is temporarily unavailable, please call (425) 671-8474.",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("request validation", () => {
  it.each([
    ["missing", "", ""],
    ["not a date", "26-10-2026", "2026-10-27"],
    ["impossible", "2026-02-31", "2026-03-02"],
    ["month out of range", "2026-13-01", "2026-13-02"],
  ])("returns 400 when from/to are %s", async (_label, from, to) => {
    const res = await get(from, to);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, code: "bad_request" });
  });

  it("returns 400 when from is after to", async () => {
    const res = await get("2026-10-27", "2026-10-26");
    expect(res.status).toBe(400);
  });

  it("returns 400 for a range wider than 62 days", async () => {
    const res = await get("2026-10-01", "2026-12-15");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/62 days/);
  });

  it("accepts a 62 day range", async () => {
    stubCalDav();
    const res = await get("2026-10-20", "2026-12-20");
    expect(res.status).toBe(200);
  });
});

describe("success", () => {
  it("returns only open slots, with the busy ones absent", async () => {
    // 10:00-10:30 Pacific on 2026-10-26 (PDT) is 17:00-17:30Z.
    stubCalDav({
      ics: [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "DTSTART:20261026T170000Z",
        "DTEND:20261026T173000Z",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    });

    const res = await get(DAY, DAY);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, timezone: "America/Los_Angeles", slotMinutes: 30 });
    const times = body.slots.map((s: { time: string }) => s.time);
    // The 15 minute buffer widens the busy block to 9:45-10:45, so 9:30, 10:00
    // and 10:30 all go; 9:00 and 11:00 are clear of it.
    expect(times).not.toContain("09:30");
    expect(times).not.toContain("10:00");
    expect(times).not.toContain("10:30");
    expect(times).toContain("09:00");
    expect(times).toContain("11:00");
    expect(times).toHaveLength(13); // 16 weekday slots less the busy one and its two buffered neighbours
    expect(body.slots[0]).toEqual({
      start: "2026-10-26T16:00:00.000Z",
      date: "2026-10-26",
      time: "09:00",
      label: "9:00 AM",
    });
  });

  it("never reveals busy events in the response", async () => {
    stubCalDav({
      ics: [
        "BEGIN:VEVENT",
        "SUMMARY:Private surgery appointment",
        "DTSTART:20261026T170000Z",
        "DTEND:20261026T173000Z",
        "END:VEVENT",
      ].join("\r\n"),
    });

    const text = await (await get(DAY, DAY)).text();

    expect(text).not.toContain("surgery");
    expect(text).not.toContain("busy");
  });

  it("omits Sundays entirely", async () => {
    stubCalDav();
    const body = await (await get("2026-11-01", "2026-11-02")).json();
    const dates = new Set(body.slots.map((s: { date: string }) => s.date));
    expect(dates.has("2026-11-01")).toBe(false); // Sunday
    expect(dates.has("2026-11-02")).toBe(true);
  });

  it("sets Cache-Control: no-store", async () => {
    stubCalDav();
    const res = await get(DAY, DAY);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("returns an empty list for a range entirely in the past", async () => {
    stubCalDav();
    const res = await get("2026-09-01", "2026-09-10");
    expect(res.status).toBe(200);
    expect((await res.json()).slots).toEqual([]);
  });
});

describe("upstream failure", () => {
  it("returns 502 with the phone fallback when CalDAV fails", async () => {
    stubCalDav({ reportStatus: 500 });

    const res = await get(DAY, DAY);

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      ok: false,
      code: "booking_upstream",
      error: "Booking is temporarily unavailable, please call (425) 671-8474.",
    });
  });

  it("returns 502 when the network call throws", async () => {
    vi.spyOn(global, "fetch").mockRejectedValue(new Error("offline"));
    const res = await get(DAY, DAY);
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("booking_upstream");
  });

  it("returns 502 and no slots for a recurring event it cannot expand", async () => {
    // Fail closed: a rule we do not understand used to be ignored, so only the
    // first occurrence of a standing call blocked anything.
    stubCalDav({
      ics: [
        "BEGIN:VEVENT",
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T103000",
        "RRULE:FREQ=YEARLY;BYWEEKNO=44",
        "END:VEVENT",
      ].join("\r\n"),
    });

    const res = await get(DAY, DAY);
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.code).toBe("booking_upstream");
    expect(body.slots).toBeUndefined();
  });

  it("blocks every occurrence of a weekly series the server did not expand", async () => {
    // The server ignored <c:expand> and returned the bare recurring VEVENT.
    // All four Mondays must lose their 10:00 slot, not just the first.
    stubCalDav({
      ics: [
        "BEGIN:VEVENT",
        "UID:weekly-call@example.com",
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
        "END:VEVENT",
      ].join("\r\n"),
    });

    const body = await (await get("2026-10-26", "2026-11-17")).json();

    expect(body.ok).toBe(true);
    const mondays = ["2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16"];
    for (const date of mondays) {
      const times = body.slots.filter((s: { date: string }) => s.date === date).map((s: { time: string }) => s.time);
      expect(times).not.toContain("10:00");
      expect(times).not.toContain("10:30"); // inside the 11:00 end plus buffer
    }
    // A Tuesday is untouched.
    const tuesday = body.slots.filter((s: { date: string }) => s.date === "2026-10-27").map((s: { time: string }) => s.time);
    expect(tuesday).toContain("10:00");
  });

  it("returns 502 and no slots when discovery finds zero calendars", async () => {
    // Fail closed: an empty calendar list used to read as "nothing is booked"
    // and every slot of the day was offered.
    vi.spyOn(global, "fetch").mockImplementation((async (url: string, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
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

    const res = await get(DAY, DAY);
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body).toEqual({
      ok: false,
      code: "booking_upstream",
      error: "Booking is temporarily unavailable, please call (425) 671-8474.",
    });
    expect(body.slots).toBeUndefined();
  });

  it("returns 502 and no slots when the configured calendar is not among the discovered ones", async () => {
    vi.stubEnv("ICLOUD_CALENDAR_NAME", "Not The Calendar");
    stubCalDav();

    const res = await get(DAY, DAY);
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.code).toBe("booking_upstream");
    expect(body.error).toBe("Booking is temporarily unavailable, please call (425) 671-8474.");
    expect(body.slots).toBeUndefined();
  });
});

describe("rate limiting", () => {
  it("returns 429 once the per-IP availability quota is used up", async () => {
    stubCalDav();
    const ip = "203.0.113.77";
    await ns.seed(`${AVAILABILITY_LIMIT.prefix}:${ip}`, AVAILABILITY_LIMIT.limit, AVAILABILITY_LIMIT.limit, AVAILABILITY_LIMIT.windowS);

    const res = await get(DAY, DAY, { "cf-connecting-ip": ip });

    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe("rate_limited");
  });
});
