import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CalDavConfigError,
  CalDavError,
  bookingConfigured,
  buildEventIcs,
  clearDiscoveryCache,
  createEvent,
  discover,
  escapeIcsText,
  eventUidForSlot,
  fetchBusy,
  foldIcsLine,
  mergeBusy,
  parseBusyFromIcs,
  parseIcsDuration,
  readCredentials,
  resolveBookingCalendar,
  unfoldIcs,
  type FetchLike,
} from "./caldav";
import { generateOpenSlots, isSlotBookable } from "./slots";

const creds = { username: "broker@example.com", password: "app-specific", bookingCalendar: "Bookings" };

/** iCloud answers from caldav.icloud.com, then moves the home to a shard. */
const PRINCIPAL_XML = `<?xml version="1.0"?>
<multistatus xmlns="DAV:"><response>
  <href>/</href>
  <propstat><prop><current-user-principal><href>/1234567/principal/</href></current-user-principal></prop></propstat>
</response></multistatus>`;

const HOME_XML = `<?xml version="1.0"?>
<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response>
  <href>/1234567/principal/</href>
  <propstat><prop><c:calendar-home-set><href>https://p42-caldav.icloud.com/1234567/calendars/</href></c:calendar-home-set></prop></propstat>
</response></multistatus>`;

const CALENDARS_XML = `<?xml version="1.0"?>
<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <response>
    <href>/1234567/calendars/</href>
    <propstat><prop><displayname></displayname><resourcetype><collection/></resourcetype></prop></propstat>
  </response>
  <response>
    <href>/1234567/calendars/work/</href>
    <propstat><prop>
      <displayname>Bookings</displayname>
      <resourcetype><collection/><c:calendar/></resourcetype>
      <c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>
    </prop></propstat>
  </response>
  <response>
    <href>/1234567/calendars/personal/</href>
    <propstat><prop>
      <displayname>Personal</displayname>
      <resourcetype><collection/><c:calendar/></resourcetype>
      <c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>
    </prop></propstat>
  </response>
  <response>
    <href>/1234567/calendars/tasks/</href>
    <propstat><prop>
      <displayname>Reminders</displayname>
      <resourcetype><collection/><c:calendar/></resourcetype>
      <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>
    </prop></propstat>
  </response>
</multistatus>`;

/**
 * A multistatus shaped like what real iCloud actually sends, not the
 * double-quoted, d:/c:-prefixed form RFC 4791's own examples use: default
 * namespaces with no prefix (`xmlns="DAV:"`) and single-quoted attributes
 * (`<comp name='VEVENT'/>`). Caught live in the go-live smoke test, where it
 * made `discover()` skip every calendar.
 */
const ICLOUD_REALISTIC_CALENDARS_XML = `<?xml version="1.0" encoding="utf-8"?>
<multistatus xmlns="DAV:">
  <response xmlns="DAV:">
    <href xmlns="DAV:">/1234567/calendars/</href>
    <propstat><prop><displayname></displayname><resourcetype><collection/></resourcetype></prop></propstat>
  </response>
  <response xmlns="DAV:">
    <href xmlns="DAV:">/1234567/calendars/work/</href>
    <propstat><prop>
      <displayname>Bookings</displayname>
      <resourcetype xmlns="DAV:"><collection/><calendar xmlns='urn:ietf:params:xml:ns:caldav'/><shared-owner xmlns='http://calendarserver.org/ns/'/></resourcetype>
      <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name='VEVENT' xmlns='urn:ietf:params:xml:ns:caldav'/><comp name='VTODO' xmlns='urn:ietf:params:xml:ns:caldav'/></supported-calendar-component-set>
    </prop></propstat>
  </response>
  <response xmlns="DAV:">
    <href xmlns="DAV:">/1234567/calendars/personal/</href>
    <propstat><prop>
      <displayname>Personal</displayname>
      <resourcetype xmlns="DAV:"><collection/><calendar xmlns='urn:ietf:params:xml:ns:caldav'/></resourcetype>
      <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name='VEVENT'/></supported-calendar-component-set>
    </prop></propstat>
  </response>
  <response xmlns="DAV:">
    <href xmlns="DAV:">/1234567/calendars/tasks/</href>
    <propstat><prop>
      <displayname>Reminders</displayname>
      <resourcetype xmlns="DAV:"><collection/><calendar xmlns='urn:ietf:params:xml:ns:caldav'/></resourcetype>
      <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name='VTODO'/></supported-calendar-component-set>
    </prop></propstat>
  </response>
</multistatus>`;

function report(ics: string) {
  const escaped = ics.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<?xml version="1.0"?>
<multistatus xmlns="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><response>
  <href>/1234567/calendars/work/one.ics</href>
  <propstat><prop><getetag>"1"</getetag><c:calendar-data>${escaped}</c:calendar-data></prop></propstat>
</response></multistatus>`;
}

function dav(body: string, url: string, status = 207) {
  const res = new Response(body, { status, headers: { "Content-Type": "application/xml" } });
  // Response.url is read-only; discovery resolves relative hrefs against it.
  Object.defineProperty(res, "url", { value: url });
  return res;
}

type Call = { url: string; init?: RequestInit };

/** A fetch stub that walks discovery, then answers REPORT/PUT from `opts`. */
function fakeServer(opts: { ics?: string; reportStatus?: number; putStatus?: number } = {}) {
  const calls: Call[] = [];
  const impl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "PROPFIND" && url === "https://caldav.icloud.com/") {
      return dav(PRINCIPAL_XML, "https://caldav.icloud.com/");
    }
    if (method === "PROPFIND" && url.includes("/principal/")) {
      return dav(HOME_XML, "https://caldav.icloud.com/1234567/principal/");
    }
    if (method === "PROPFIND") {
      return dav(CALENDARS_XML, "https://p42-caldav.icloud.com/1234567/calendars/");
    }
    if (method === "REPORT") {
      if (opts.reportStatus && opts.reportStatus >= 400) return dav("error", url, opts.reportStatus);
      return dav(report(opts.ics ?? "BEGIN:VCALENDAR\r\nEND:VCALENDAR"), url);
    }
    if (method === "PUT") {
      return new Response("", { status: opts.putStatus ?? 201 });
    }
    return new Response("", { status: 405 });
  };
  return { impl, calls };
}

beforeEach(() => {
  clearDiscoveryCache();
});
afterEach(() => {
  vi.unstubAllEnvs();
  clearDiscoveryCache();
});

describe("credentials", () => {
  it("throws CalDavConfigError naming every missing variable", () => {
    expect(() => readCredentials({})).toThrow(CalDavConfigError);
    try {
      readCredentials({});
    } catch (e) {
      const message = (e as Error).message;
      expect(message).toContain("ICLOUD_CALDAV_USER");
      expect(message).toContain("ICLOUD_CALDAV_APP_PASSWORD");
      expect(message).toContain("ICLOUD_CALENDAR_NAME");
    }
  });

  it("throws when only the password is missing, and never echoes a value", () => {
    const env = { ICLOUD_CALDAV_USER: "u@example.com", ICLOUD_CALENDAR_NAME: "Bookings" };
    try {
      readCredentials(env);
      throw new Error("expected a throw");
    } catch (e) {
      expect(e).toBeInstanceOf(CalDavConfigError);
      expect((e as Error).message).toContain("ICLOUD_CALDAV_APP_PASSWORD");
      expect((e as Error).message).not.toContain("u@example.com");
    }
  });

  it("treats blank values as missing", () => {
    expect(
      bookingConfigured({ ICLOUD_CALDAV_USER: " ", ICLOUD_CALDAV_APP_PASSWORD: "p", ICLOUD_CALENDAR_NAME: "c" }),
    ).toBe(false);
    expect(
      bookingConfigured({ ICLOUD_CALDAV_USER: "u", ICLOUD_CALDAV_APP_PASSWORD: "p", ICLOUD_CALENDAR_NAME: "c" }),
    ).toBe(true);
  });

  it("reads from process.env by default", () => {
    vi.stubEnv("ICLOUD_CALDAV_USER", "u@example.com");
    vi.stubEnv("ICLOUD_CALDAV_APP_PASSWORD", "secret");
    vi.stubEnv("ICLOUD_CALENDAR_NAME", "Bookings");
    expect(bookingConfigured()).toBe(true);
    expect(readCredentials().bookingCalendar).toBe("Bookings");
  });

  it("does not fall back to the old ICLOUD_USERNAME/_APP_PASSWORD/_BOOKING_CALENDAR names", () => {
    // These three names were never bound; the canonical ones in Infisical
    // /cloudflare are ICLOUD_CALDAV_USER/_CALDAV_APP_PASSWORD/_CALENDAR_NAME,
    // shared with the engine. Reading both would duplicate the credential.
    const legacy = {
      ICLOUD_USERNAME: "u@example.com",
      ICLOUD_APP_PASSWORD: "p",
      ICLOUD_BOOKING_CALENDAR: "Work",
    };
    expect(bookingConfigured(legacy)).toBe(false);
    expect(() => readCredentials(legacy)).toThrow(CalDavConfigError);
  });
});

describe("ICS parsing", () => {
  it("reads a UTC event", () => {
    const busy = parseBusyFromIcs(
      ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:a", "DTSTART:20261026T170000Z", "DTEND:20261026T173000Z", "END:VEVENT", "END:VCALENDAR"].join("\r\n"),
    );
    expect(busy).toEqual([{ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T17:30:00.000Z" }]);
  });

  it("reads a TZID event by converting its wall clock", () => {
    const busy = parseBusyFromIcs(
      [
        "BEGIN:VEVENT",
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T103000",
        "END:VEVENT",
      ].join("\r\n"),
    );
    // 10:00 Pacific on 2026-10-26 is PDT, so 17:00Z.
    expect(busy).toEqual([{ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T17:30:00.000Z" }]);
  });

  it("reads a floating time (no Z, no TZID) as Pacific, under PDT and PST", () => {
    // A floating 10:00-11:00 is 10:00-11:00 Pacific. Under PDT (UTC-7) that is
    // 17:00-18:00Z; under PST (UTC-8) it is 18:00-19:00Z. Read as UTC it would
    // have landed at 2:00-3:00 AM Pacific and blocked nothing.
    const pdt = parseBusyFromIcs(
      ["BEGIN:VEVENT", "DTSTART:20261026T100000", "DTEND:20261026T110000", "END:VEVENT"].join("\r\n"),
    );
    expect(pdt).toEqual([{ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T18:00:00.000Z" }]);

    const pst = parseBusyFromIcs(
      ["BEGIN:VEVENT", "DTSTART:20261102T100000", "DTEND:20261102T110000", "END:VEVENT"].join("\r\n"),
    );
    expect(pst).toEqual([{ start: "2026-11-02T18:00:00.000Z", end: "2026-11-02T19:00:00.000Z" }]);
  });

  it("falls back to Pacific for an unknown or malformed TZID", () => {
    // Intl rejects the zone; Pacific is the safe read because it is the only
    // zone that puts the block where Connor's calendar really shows it.
    // Dropping the event instead would open a slot that is actually busy.
    const unknown = parseBusyFromIcs(
      [
        "BEGIN:VEVENT",
        "DTSTART;TZID=Mars/Olympus_Mons:20261026T100000",
        "DTEND;TZID=Mars/Olympus_Mons:20261026T110000",
        "END:VEVENT",
      ].join("\r\n"),
    );
    expect(unknown).toEqual([{ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T18:00:00.000Z" }]);
  });

  it("leaves the Z and TZID forms untouched", () => {
    // Z stays UTC: 17:00Z is 10:00 AM PDT, not 10:00 AM read as Pacific.
    expect(
      parseBusyFromIcs(["BEGIN:VEVENT", "DTSTART:20261026T170000Z", "DTEND:20261026T173000Z", "END:VEVENT"].join("\r\n")),
    ).toEqual([{ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T17:30:00.000Z" }]);
    // An explicit non-Pacific TZID is converted through that zone, not Pacific.
    expect(
      parseBusyFromIcs(
        [
          "BEGIN:VEVENT",
          "DTSTART;TZID=America/New_York:20261026T130000",
          "DTEND;TZID=America/New_York:20261026T133000",
          "END:VEVENT",
        ].join("\r\n"),
      ),
    ).toEqual([{ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T17:30:00.000Z" }]);
  });

  it("unfolds a folded line before parsing it", () => {
    expect(unfoldIcs("DTSTART:2026102\r\n 6T170000Z")).toEqual(["DTSTART:20261026T170000Z"]);
    const busy = parseBusyFromIcs(
      ["BEGIN:VEVENT", "DTSTART:2026102", " 6T170000Z", "DTEND:20261026T1", "\t73000Z", "END:VEVENT"].join("\r\n"),
    );
    expect(busy).toEqual([{ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T17:30:00.000Z" }]);
  });

  it("derives the end from DURATION when DTEND is absent", () => {
    const busy = parseBusyFromIcs(
      ["BEGIN:VEVENT", "DTSTART:20261026T170000Z", "DURATION:PT1H30M", "END:VEVENT"].join("\r\n"),
    );
    expect(busy).toEqual([{ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T18:30:00.000Z" }]);
    expect(parseIcsDuration("PT30M")).toBe(1_800_000);
    expect(parseIcsDuration("P1D")).toBe(86_400_000);
    expect(parseIcsDuration("nonsense")).toBeNull();
  });

  it("treats a one day all-day event as busy for that whole Pacific day", () => {
    // 2026-10-26 is PDT (UTC-7): Pacific midnight is 07:00Z, and DTEND is
    // exclusive, so the block ends at the 27th's Pacific midnight.
    const expected = [{ start: "2026-10-26T07:00:00.000Z", end: "2026-10-27T07:00:00.000Z" }];
    expect(
      parseBusyFromIcs(
        ["BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261026", "DTEND;VALUE=DATE:20261027", "END:VEVENT"].join("\r\n"),
      ),
    ).toEqual(expected);
    // A bare 8-digit date is a DATE value even without VALUE=DATE.
    expect(
      parseBusyFromIcs(["BEGIN:VEVENT", "DTSTART:20261026", "DTEND:20261027", "END:VEVENT"].join("\r\n")),
    ).toEqual(expected);
  });

  it("treats an all-day event with no DTEND as one day", () => {
    expect(
      parseBusyFromIcs(["BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261026", "END:VEVENT"].join("\r\n")),
    ).toEqual([{ start: "2026-10-26T07:00:00.000Z", end: "2026-10-27T07:00:00.000Z" }]);
    // P1D says the same thing the other way round.
    expect(
      parseBusyFromIcs(
        ["BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261026", "DURATION:P1D", "END:VEVENT"].join("\r\n"),
      ),
    ).toEqual([{ start: "2026-10-26T07:00:00.000Z", end: "2026-10-27T07:00:00.000Z" }]);
  });

  it("covers every day of a multi-day all-day event, DTEND exclusive", () => {
    // A three day block: the 26th, 27th and 28th. DTEND 20261029 is not busy.
    expect(
      parseBusyFromIcs(
        ["BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261026", "DTEND;VALUE=DATE:20261029", "END:VEVENT"].join("\r\n"),
      ),
    ).toEqual([{ start: "2026-10-26T07:00:00.000Z", end: "2026-10-29T07:00:00.000Z" }]);
    expect(
      parseBusyFromIcs(
        ["BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261026", "DURATION:P3D", "END:VEVENT"].join("\r\n"),
      ),
    ).toEqual([{ start: "2026-10-26T07:00:00.000Z", end: "2026-10-29T07:00:00.000Z" }]);
  });

  it("spans the real 23 or 25 hours across a DST change", () => {
    // 2026-11-01 is the PDT -> PST change. Pacific midnight on the 1st is
    // 07:00Z (PDT) and on the 2nd is 08:00Z (PST): 25 hours, not 24.
    const fallBack = parseBusyFromIcs(
      ["BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261101", "DTEND;VALUE=DATE:20261102", "END:VEVENT"].join("\r\n"),
    );
    expect(fallBack).toEqual([{ start: "2026-11-01T07:00:00.000Z", end: "2026-11-02T08:00:00.000Z" }]);
    expect(Date.parse(fallBack[0].end) - Date.parse(fallBack[0].start)).toBe(25 * 3_600_000);

    // 2027-03-14 is the PST -> PDT change: midnight to midnight is 23 hours.
    const springForward = parseBusyFromIcs(
      ["BEGIN:VEVENT", "DTSTART;VALUE=DATE:20270314", "DTEND;VALUE=DATE:20270315", "END:VEVENT"].join("\r\n"),
    );
    expect(springForward).toEqual([{ start: "2027-03-14T08:00:00.000Z", end: "2027-03-15T07:00:00.000Z" }]);
    expect(Date.parse(springForward[0].end) - Date.parse(springForward[0].start)).toBe(23 * 3_600_000);
  });

  it("skips a transparent or cancelled all-day event", () => {
    // An all-day event that does not hold time stays ignored, so Connor can
    // still mark a day without closing it.
    expect(
      parseBusyFromIcs(
        [
          "BEGIN:VEVENT",
          "DTSTART;VALUE=DATE:20261026",
          "DTEND;VALUE=DATE:20261027",
          "TRANSP:TRANSPARENT",
          "END:VEVENT",
        ].join("\r\n"),
      ),
    ).toEqual([]);
    expect(
      parseBusyFromIcs(
        [
          "BEGIN:VEVENT",
          "DTSTART;VALUE=DATE:20261026",
          "DTEND;VALUE=DATE:20261027",
          "STATUS:CANCELLED",
          "END:VEVENT",
        ].join("\r\n"),
      ),
    ).toEqual([]);
  });

  it("ignores cancelled and transparent events", () => {
    const cancelled = parseBusyFromIcs(
      ["BEGIN:VEVENT", "DTSTART:20261026T170000Z", "DTEND:20261026T173000Z", "STATUS:CANCELLED", "END:VEVENT"].join("\r\n"),
    );
    const transparent = parseBusyFromIcs(
      ["BEGIN:VEVENT", "DTSTART:20261026T170000Z", "DTEND:20261026T173000Z", "TRANSP:TRANSPARENT", "END:VEVENT"].join("\r\n"),
    );
    expect(cancelled).toEqual([]);
    expect(transparent).toEqual([]);
  });

  it("keeps a confirmed opaque event alongside ignored ones", () => {
    const busy = parseBusyFromIcs(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "DTSTART:20261026T170000Z",
        "DTEND:20261026T173000Z",
        "STATUS:CANCELLED",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART:20261026T180000Z",
        "DTEND:20261026T190000Z",
        "STATUS:CONFIRMED",
        "TRANSP:OPAQUE",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    );
    expect(busy).toEqual([{ start: "2026-10-26T18:00:00.000Z", end: "2026-10-26T19:00:00.000Z" }]);
  });

  it("skips an event with no usable end", () => {
    expect(parseBusyFromIcs(["BEGIN:VEVENT", "DTSTART:20261026T170000Z", "END:VEVENT"].join("\r\n"))).toEqual([]);
    expect(
      parseBusyFromIcs(
        ["BEGIN:VEVENT", "DTSTART:20261026T170000Z", "DTEND:20261026T170000Z", "END:VEVENT"].join("\r\n"),
      ),
    ).toEqual([]);
  });

  it("merges overlapping and touching intervals", () => {
    expect(
      mergeBusy([
        { start: "2026-10-26T17:00:00Z", end: "2026-10-26T17:30:00Z" },
        { start: "2026-10-26T17:15:00Z", end: "2026-10-26T18:00:00Z" },
        { start: "2026-10-26T18:00:00Z", end: "2026-10-26T18:30:00Z" },
        { start: "2026-10-26T20:00:00Z", end: "2026-10-26T21:00:00Z" },
      ]),
    ).toEqual([
      { start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T18:30:00.000Z" },
      { start: "2026-10-26T20:00:00.000Z", end: "2026-10-26T21:00:00.000Z" },
    ]);
  });
});

describe("all-day events against the slot rules", () => {
  it("offers no slot on a day covered by an all-day event", () => {
    const busy = parseBusyFromIcs(
      ["BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261026", "DTEND;VALUE=DATE:20261027", "END:VEVENT"].join("\r\n"),
    );
    const now = new Date("2026-10-20T12:00:00Z");

    const slots = generateOpenSlots({ fromDate: "2026-10-26", toDate: "2026-10-26", now, busy });
    expect(slots).toEqual([]);
    // And the exact instant cannot be booked either: 16:00Z is 9 AM PDT.
    expect(isSlotBookable("2026-10-26T16:00:00.000Z", now, busy)).toBe(false);
  });

  it("leaves the neighbouring days open", () => {
    const busy = parseBusyFromIcs(
      ["BEGIN:VEVENT", "DTSTART;VALUE=DATE:20261027", "DTEND;VALUE=DATE:20261028", "END:VEVENT"].join("\r\n"),
    );
    const now = new Date("2026-10-20T12:00:00Z");
    const dates = new Set(
      generateOpenSlots({ fromDate: "2026-10-26", toDate: "2026-10-28", now, busy }).map(s => s.date),
    );
    expect(dates.has("2026-10-27")).toBe(false);
    expect(dates.has("2026-10-26")).toBe(true);
    expect(dates.has("2026-10-28")).toBe(true);
  });
});

describe("buildEventIcs", () => {
  const input = {
    uid: "abc-123@grayyachts.com",
    start: new Date("2026-10-26T17:00:00Z"),
    name: "Connor Buyer",
    phone: "(425) 555-0100",
    email: "buyer@example.com",
    boat: "2018 Boston Whaler 280",
    location: "Shilshole Bay Marina",
    intent: "selling" as const,
    now: new Date("2026-10-20T12:00:00Z"),
  };

  it("builds a 30 minute VEVENT with the expected fields", () => {
    const ics = buildEventIcs(input);
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("UID:abc-123@grayyachts.com");
    expect(ics).toContain("DTSTAMP:20261020T120000Z");
    expect(ics).toContain("DTSTART:20261026T170000Z");
    expect(ics).toContain("DTEND:20261026T173000Z");
    expect(ics).toContain("END:VCALENDAR");
    expect(ics.endsWith("\r\n")).toBe(true);
  });

  it("writes the summary as Call <name> (<boat>), <intent>", () => {
    expect(buildEventIcs(input)).toContain("SUMMARY:Call Connor Buyer (2018 Boston Whaler 280)\\, selling");
    expect(buildEventIcs({ ...input, intent: "buying" })).toContain("\\, buying");
  });

  it("includes the lead details and the source line in the description", () => {
    const ics = buildEventIcs(input).replace(/\r\n /g, "");
    expect(ics).toContain("Name: Connor Buyer");
    expect(ics).toContain("Phone: (425) 555-0100");
    expect(ics).toContain("Email: buyer@example.com");
    expect(ics).toContain("Boat: 2018 Boston Whaler 280");
    expect(ics).toContain("Location: Shilshole Bay Marina");
    expect(ics).toContain("Selling or buying: selling");
    expect(ics).toContain("Booked via grayyachts.com/book");
  });

  it("includes a 15 minute alarm", () => {
    const ics = buildEventIcs(input);
    expect(ics).toContain("BEGIN:VALARM");
    expect(ics).toContain("TRIGGER:-PT15M");
    expect(ics).toContain("END:VALARM");
  });

  it("escapes backslash, comma, semicolon and newline per RFC 5545", () => {
    expect(escapeIcsText("a\\b")).toBe("a\\\\b");
    expect(escapeIcsText("a,b")).toBe("a\\,b");
    expect(escapeIcsText("a;b")).toBe("a\\;b");
    expect(escapeIcsText("a\nb")).toBe("a\\nb");
    expect(escapeIcsText("a\r\nb")).toBe("a\\nb");

    const ics = buildEventIcs({ ...input, name: "Smith; Jones, Ltd\\Co", location: "Pier 9\nSeattle" });
    const unfolded = ics.replace(/\r\n /g, "");
    expect(unfolded).toContain("Smith\\; Jones\\, Ltd\\\\Co");
    expect(unfolded).toContain("Pier 9\\nSeattle");
    // The raw newline must not survive into the body.
    expect(ics.split("\r\n").some(l => l === "Seattle")).toBe(false);
  });

  it("keeps U+2028, U+2029 and U+0085 out of the ICS entirely", () => {
    const L = "\u2028";
    const P = "\u2029";
    const N = "\u0085";
    const SEP_RE = /[\u2028\u2029\u0085]/;

    expect(escapeIcsText(`a${L}b`)).toBe("a b");
    expect(escapeIcsText(`a${P}b`)).toBe("a b");
    expect(escapeIcsText(`a${N}b`)).toBe("a b");

    // Even if a caller skips validate.ts, nothing reaches the body.
    const ics = buildEventIcs({
      ...input,
      name: `Test${L}Visitor`,
      boat: `2018 Boston${P}Whaler`,
      location: `Pier 9${N}Seattle`,
    });
    expect(SEP_RE.test(ics)).toBe(false);
    const unfolded = ics.replace(/\r\n /g, "");
    expect(unfolded).toContain("Test Visitor");
    expect(unfolded).toContain("2018 Boston Whaler");
    expect(unfolded).toContain("Pier 9 Seattle");
    // And no line of the result is anything but a real folded content line.
    for (const line of ics.split("\r\n")) {
      expect(line).not.toBe("Visitor");
      expect(line).not.toBe("Seattle");
    }
  });

  it("folds lines to 75 octets with a single leading space", () => {
    const ics = buildEventIcs({ ...input, boat: "A very long boat description ".repeat(5).trim() });
    for (const line of ics.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(ics).toMatch(/\r\n /);
    // Unfolding restores the original content.
    const unfolded = ics.replace(/\r\n /g, "");
    expect(unfolded).toContain("A very long boat description");
  });

  it("folds without splitting a multi-byte character", () => {
    const folded = foldIcsLine(`SUMMARY:${"é".repeat(60)}`);
    for (const line of folded.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(folded.replace(/\r\n /g, "")).toBe(`SUMMARY:${"é".repeat(60)}`);
  });

  it("leaves a short line unfolded", () => {
    expect(foldIcsLine("SUMMARY:short")).toBe("SUMMARY:short");
  });

  it("derives one deterministic UID per slot", () => {
    // Deterministic on purpose: If-None-Match: * only stops a second PUT to the
    // same resource, so a random UID per request let two bookings for one slot
    // write two files and double-book the half hour.
    const slotMs = Date.parse("2026-10-26T17:00:00.000Z");
    const uid = eventUidForSlot(slotMs);
    expect(uid).toBe(`gy-book-${slotMs}@grayyachts.com`);
    expect(uid.endsWith("@grayyachts.com")).toBe(true);
    // Same slot, same UID; a different slot, a different one.
    expect(eventUidForSlot(slotMs)).toBe(uid);
    expect(eventUidForSlot(slotMs + 30 * 60_000)).not.toBe(uid);
  });
});

describe("discover against real iCloud XML shapes", () => {
  it("finds the VEVENT calendars when attributes are single-quoted and elements are unprefixed", async () => {
    // Regression for the go-live smoke test: real iCloud answered with
    // single-quoted `name='VEVENT'` and default-namespace, unprefixed
    // elements, and the old `name="VEVENT"` regex skipped every calendar.
    const impl: FetchLike = async (url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PROPFIND" && url === "https://caldav.icloud.com/") {
        return dav(PRINCIPAL_XML, "https://caldav.icloud.com/");
      }
      if (method === "PROPFIND" && url.includes("/principal/")) {
        return dav(HOME_XML, "https://caldav.icloud.com/1234567/principal/");
      }
      return dav(ICLOUD_REALISTIC_CALENDARS_XML, "https://p42-caldav.icloud.com/1234567/calendars/");
    };

    const result = await discover(creds, impl);

    // The home collection itself and the VTODO-only calendar are excluded;
    // "work" (mixed VEVENT/VTODO) and "personal" (VEVENT only) are kept.
    expect(result.calendars.map(c => c.displayName).sort()).toEqual(["Bookings", "Personal"]);
    expect(result.calendars.map(c => c.url)).toContain("https://p42-caldav.icloud.com/1234567/calendars/work/");
    expect(result.calendars.map(c => c.url)).toContain("https://p42-caldav.icloud.com/1234567/calendars/personal/");
  });

  it("still excludes a calendar whose only single-quoted component is VTODO", async () => {
    const impl: FetchLike = async (url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PROPFIND" && url === "https://caldav.icloud.com/") {
        return dav(PRINCIPAL_XML, "https://caldav.icloud.com/");
      }
      if (method === "PROPFIND" && url.includes("/principal/")) {
        return dav(HOME_XML, "https://caldav.icloud.com/1234567/principal/");
      }
      return dav(ICLOUD_REALISTIC_CALENDARS_XML, "https://p42-caldav.icloud.com/1234567/calendars/");
    };

    const result = await discover(creds, impl);
    expect(result.calendars.map(c => c.displayName)).not.toContain("Reminders");
  });
});

describe("fetchBusy against real iCloud XML shapes", () => {
  const from = new Date("2026-10-26T00:00:00Z");
  const to = new Date("2026-10-27T00:00:00Z");

  it("discovers calendars and reads busy times when iCloud uses single-quoted attributes", async () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "DTSTART:20261026T170000Z",
      "DTEND:20261026T173000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const impl: FetchLike = async (url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PROPFIND" && url === "https://caldav.icloud.com/") {
        return dav(PRINCIPAL_XML, "https://caldav.icloud.com/");
      }
      if (method === "PROPFIND" && url.includes("/principal/")) {
        return dav(HOME_XML, "https://caldav.icloud.com/1234567/principal/");
      }
      if (method === "PROPFIND") {
        return dav(ICLOUD_REALISTIC_CALENDARS_XML, "https://p42-caldav.icloud.com/1234567/calendars/");
      }
      if (method === "REPORT") return dav(report(ics), url);
      return new Response("", { status: 405 });
    };

    const busy = await fetchBusy(from, to, creds, impl);
    expect(busy).toEqual([{ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T17:30:00.000Z" }]);
  });
});

describe("resolveBookingCalendar", () => {
  const calendars = [
    { url: "https://p42-caldav.icloud.com/1234567/calendars/work/", displayName: "Bookings" },
    { url: "https://p42-caldav.icloud.com/1234567/calendars/personal/", displayName: "Personal" },
  ];

  it("matches a display name case-insensitively", () => {
    expect(resolveBookingCalendar(calendars, "bookings")?.url).toBe(calendars[0].url);
    expect(resolveBookingCalendar(calendars, "BOOKINGS")?.url).toBe(calendars[0].url);
  });

  it("matches a full calendar URL that is one of the discovered calendars", () => {
    expect(resolveBookingCalendar(calendars, calendars[1].url)?.displayName).toBe("Personal");
    // A trailing-slash difference still resolves to the same calendar.
    expect(resolveBookingCalendar(calendars, calendars[1].url.replace(/\/$/, ""))?.displayName).toBe("Personal");
  });

  it("returns null when the name is not found", () => {
    expect(resolveBookingCalendar(calendars, "Nope")).toBeNull();
  });

  it("rejects a URL that is not one of the discovered calendars", () => {
    // A mistyped or tampered value must never become a write target: the lead's
    // name, phone and email are in the body of that PUT.
    expect(resolveBookingCalendar(calendars, "https://evil.example.com/calendars/work/")).toBeNull();
    // Same host, different path: still not a calendar discovery returned.
    expect(resolveBookingCalendar(calendars, "https://p42-caldav.icloud.com/1234567/calendars/other/")).toBeNull();
    // The calendar home itself is not a calendar.
    expect(resolveBookingCalendar(calendars, "https://p42-caldav.icloud.com/1234567/calendars/")).toBeNull();
  });

  it("returns null for any value when discovery found no calendars", () => {
    expect(resolveBookingCalendar([], "https://p42-caldav.icloud.com/1234567/calendars/work/")).toBeNull();
    expect(resolveBookingCalendar([], "Work")).toBeNull();
  });
});

describe("fetchBusy", () => {
  const from = new Date("2026-10-26T00:00:00Z");
  const to = new Date("2026-10-27T00:00:00Z");

  it("discovers the home, reports per VEVENT calendar and returns merged busy times", async () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "DTSTART:20261026T170000Z",
      "DTEND:20261026T173000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const { impl, calls } = fakeServer({ ics });

    const busy = await fetchBusy(from, to, creds, impl);

    const methods = calls.map(c => (c.init?.method ?? "GET").toUpperCase());
    expect(methods.filter(m => m === "PROPFIND")).toHaveLength(3);
    // Two VEVENT calendars; the VTODO one and the home collection are skipped.
    expect(methods.filter(m => m === "REPORT")).toHaveLength(2);
    // Each calendar contributed the same block, merged to one.
    expect(busy).toEqual([{ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T17:30:00.000Z" }]);
  });

  it("asks the server to expand recurring events inside a time range", async () => {
    const { impl, calls } = fakeServer();
    await fetchBusy(from, to, creds, impl);
    const reportBody = String(calls.find(c => c.init?.method === "REPORT")?.init?.body ?? "");
    expect(reportBody).toContain("calendar-query");
    expect(reportBody).toContain("expand");
    expect(reportBody).toContain('name="VEVENT"');
    expect(reportBody).toContain("time-range");
    expect(reportBody).toContain('start="20261026T000000Z"');
  });

  it("resolves the sharded calendar home from the response URL", async () => {
    const { impl, calls } = fakeServer();
    await fetchBusy(from, to, creds, impl);
    const reports = calls.filter(c => c.init?.method === "REPORT").map(c => c.url);
    expect(reports.every(u => u.startsWith("https://p42-caldav.icloud.com/1234567/calendars/"))).toBe(true);
  });

  it("sends Basic auth and never leaks the password into a thrown message", async () => {
    const { impl, calls } = fakeServer({ reportStatus: 500 });
    await expect(fetchBusy(from, to, creds, impl)).rejects.toThrow(CalDavError);
    try {
      await fetchBusy(from, to, creds, impl);
    } catch (e) {
      expect((e as Error).message).not.toContain(creds.password);
      expect((e as Error).message).not.toContain(creds.username);
    }
    const auth = (calls[0].init?.headers as Record<string, string>).Authorization;
    expect(auth).toBe(`Basic ${btoa(`${creds.username}:${creds.password}`)}`);
  });

  it("caches discovery for repeated lookups", async () => {
    const { impl, calls } = fakeServer();
    await fetchBusy(from, to, creds, impl);
    await fetchBusy(from, to, creds, impl);
    expect(calls.filter(c => (c.init?.method ?? "").toUpperCase() === "PROPFIND")).toHaveLength(3);
    expect(calls.filter(c => c.init?.method === "REPORT")).toHaveLength(4);
  });

  it("throws CalDavError when the network call itself fails", async () => {
    const impl: FetchLike = async () => {
      throw new Error("socket closed: Basic c2VjcmV0");
    };
    const error = await fetchBusy(from, to, creds, impl).catch(e => e);
    expect(error).toBeInstanceOf(CalDavError);
    expect((error as Error).message).not.toContain("c2VjcmV0");
  });

  it("throws CalDavError when discovery returns no principal", async () => {
    const impl: FetchLike = async url => dav("<multistatus xmlns='DAV:'></multistatus>", url);
    await expect(fetchBusy(from, to, creds, impl)).rejects.toThrow(CalDavError);
  });

  it("fails closed when discovery returns zero calendars", async () => {
    // This used to return [], which looks exactly like "nothing is booked" —
    // every slot in the calendar would have been offered.
    const impl: FetchLike = async (url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PROPFIND" && url === "https://caldav.icloud.com/") return dav(PRINCIPAL_XML, url);
      if (method === "PROPFIND" && url.includes("/principal/")) {
        return dav(HOME_XML, "https://caldav.icloud.com/1234567/principal/");
      }
      // The home collection answers, but lists no calendars under it.
      return dav(
        `<?xml version="1.0"?><multistatus xmlns="DAV:"><response>
           <href>/1234567/calendars/</href>
           <propstat><prop><displayname></displayname><resourcetype><collection/></resourcetype></prop></propstat>
         </response></multistatus>`,
        "https://p42-caldav.icloud.com/1234567/calendars/",
      );
    };
    const error = await fetchBusy(from, to, creds, impl).catch(e => e);
    expect(error).toBeInstanceOf(CalDavError);
    expect((error as Error).message).toMatch(/no event calendars/i);
  });

  it("fails closed when the configured calendar is not among the discovered ones", async () => {
    // Checked at read time, not just at write time: a name that does not
    // resolve means the configuration is wrong, so the busy list cannot be
    // trusted, and the visitor finds out before filling in the form.
    const { impl } = fakeServer();
    const error = await fetchBusy(from, to, { ...creds, bookingCalendar: "Typo" }, impl).catch(e => e);
    expect(error).toBeInstanceOf(CalDavError);
    expect((error as Error).message).toMatch(/booking calendar was not found/i);
  });

  it("fails closed when the configured calendar is a URL outside the discovered set", async () => {
    const { impl } = fakeServer();
    const error = await fetchBusy(
      from,
      to,
      { ...creds, bookingCalendar: "https://evil.example.com/calendars/work/" },
      impl,
    ).catch(e => e);
    expect(error).toBeInstanceOf(CalDavError);
  });

  it("expands a recurring event the server left unexpanded, in the query window", async () => {
    const { impl } = fakeServer({
      ics: [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "UID:weekly@example.com",
        "DTSTART;TZID=America/Los_Angeles:20261019T100000",
        "DTEND;TZID=America/Los_Angeles:20261019T103000",
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n"),
    });

    // A three week window starting before the first occurrence in it.
    const busy = await fetchBusy(
      new Date("2026-10-26T00:00:00Z"),
      new Date("2026-11-10T00:00:00Z"),
      creds,
      impl,
    );

    // The series started on the 19th, outside the window, so only the 26th,
    // 2nd and 9th come back — and both calendars returned the same series, so
    // mergeBusy collapses the duplicates.
    expect(busy.map(i => i.start)).toEqual([
      "2026-10-26T17:00:00.000Z",
      "2026-11-02T18:00:00.000Z", // PST after the DST change
      "2026-11-09T18:00:00.000Z",
    ]);
  });

  it("fails closed on a recurrence rule it cannot expand", async () => {
    const { impl } = fakeServer({
      ics: [
        "BEGIN:VEVENT",
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T103000",
        "RRULE:FREQ=MINUTELY;INTERVAL=15",
        "END:VEVENT",
      ].join("\r\n"),
    });
    const error = await fetchBusy(from, to, creds, impl).catch(e => e);
    expect(error).toBeInstanceOf(CalDavError);
    expect((error as Error).message).toMatch(/unsupported recurrence/);
  });

  it("fails closed when a calendar REPORT fails", async () => {
    const { impl } = fakeServer({ reportStatus: 503 });
    const error = await fetchBusy(from, to, creds, impl).catch(e => e);
    expect(error).toBeInstanceOf(CalDavError);
    expect((error as CalDavError).status).toBe(503);
  });
});

describe("createEvent", () => {
  const input = {
    uid: "abc-123@grayyachts.com",
    start: new Date("2026-10-26T17:00:00Z"),
    name: "Connor Buyer",
    phone: "(425) 555-0100",
    email: "buyer@example.com",
    boat: "2018 Boston Whaler 280",
    location: "Shilshole Bay Marina",
    intent: "selling" as const,
    now: new Date("2026-10-20T12:00:00Z"),
  };

  it("PUTs the event to the named calendar with If-None-Match", async () => {
    const { impl, calls } = fakeServer();
    const result = await createEvent(input, creds, impl);

    const put = calls.find(c => c.init?.method === "PUT");
    expect(put?.url).toBe("https://p42-caldav.icloud.com/1234567/calendars/work/abc-123%40grayyachts.com.ics");
    const headers = put?.init?.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("text/calendar; charset=utf-8");
    expect(headers["If-None-Match"]).toBe("*");
    expect(String(put?.init?.body)).toContain("BEGIN:VEVENT");
    expect(result).toMatchObject({ uid: input.uid, calendarUrl: "https://p42-caldav.icloud.com/1234567/calendars/work/" });
  });

  it("writes to a calendar given as a full URL", async () => {
    const { impl, calls } = fakeServer();
    await createEvent(input, { ...creds, bookingCalendar: "https://p42-caldav.icloud.com/1234567/calendars/personal/" }, impl);
    expect(calls.find(c => c.init?.method === "PUT")?.url).toContain("/calendars/personal/");
  });

  it("throws CalDavError when the configured calendar is not found", async () => {
    const { impl } = fakeServer();
    await expect(createEvent(input, { ...creds, bookingCalendar: "Missing" }, impl)).rejects.toThrow(CalDavError);
  });

  it("throws CalDavError with the status when the PUT is rejected", async () => {
    const { impl } = fakeServer({ putStatus: 412 });
    const error = await createEvent(input, creds, impl).catch(e => e);
    expect(error).toBeInstanceOf(CalDavError);
    expect((error as CalDavError).status).toBe(412);
    expect((error as Error).message).not.toContain(creds.password);
  });
});
