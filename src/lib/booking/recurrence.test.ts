import { describe, expect, it } from "vitest";
import { CalDavError } from "./caldav-error";
import { parseBusyFromIcs } from "./caldav";
import { parseRrule, seriesEndedBefore } from "./recurrence";
import { generateOpenSlots, isSlotBookable } from "./slots";

/**
 * The expander is exercised through parseBusyFromIcs rather than directly,
 * because that is the path fetchBusy takes and it covers the DTSTART/TZID
 * plumbing as well as the rule itself.
 */
function busy(lines: string[], from: string, to: string) {
  return parseBusyFromIcs(lines.join("\r\n"), { from: new Date(from), to: new Date(to) });
}

function vevent(props: string[]) {
  return ["BEGIN:VCALENDAR", "BEGIN:VEVENT", ...props, "END:VEVENT", "END:VCALENDAR"];
}

/** Pacific wall-clock starts, so DST mistakes are visible. */
const pacificTimes = (intervals: { start: string; end: string }[]) =>
  intervals.map(i =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(new Date(i.start)),
  );

describe("parseRrule", () => {
  it("reads the supported parts with their defaults", () => {
    const rule = parseRrule("FREQ=WEEKLY");
    expect(rule).toMatchObject({ freq: "WEEKLY", interval: 1, count: null, until: null, wkst: 1 });
    expect(rule.byDay).toEqual([]);
  });

  it("reads INTERVAL, COUNT, BYDAY, BYMONTHDAY, BYMONTH, BYSETPOS and WKST", () => {
    expect(parseRrule("FREQ=DAILY;INTERVAL=3;COUNT=4")).toMatchObject({ interval: 3, count: 4 });
    expect(parseRrule("FREQ=WEEKLY;BYDAY=MO,WE,FR").byDay).toEqual([1, 3, 5]);
    expect(parseRrule("FREQ=WEEKLY;WKST=SU").wkst).toBe(0);
    expect(parseRrule("FREQ=MONTHLY;BYDAY=2MO").byDayOrdinal).toEqual([{ ordinal: 2, weekday: 1 }]);
    expect(parseRrule("FREQ=MONTHLY;BYDAY=-1FR").byDayOrdinal).toEqual([{ ordinal: -1, weekday: 5 }]);
    expect(parseRrule("FREQ=MONTHLY;BYMONTHDAY=1,-1").byMonthDay).toEqual([1, -1]);
    expect(parseRrule("FREQ=YEARLY;BYMONTH=3,9").byMonth).toEqual([3, 9]);
    expect(parseRrule("FREQ=MONTHLY;BYDAY=MO;BYSETPOS=-1").bySetPos).toEqual([-1]);
  });

  it("reads UNTIL in its date, UTC and floating forms", () => {
    expect(parseRrule("FREQ=DAILY;UNTIL=20261231").until).toEqual({
      ms: Date.UTC(2026, 11, 31),
      allDay: true,
    });
    expect(parseRrule("FREQ=DAILY;UNTIL=20261231T235959Z").until).toEqual({
      ms: Date.UTC(2026, 11, 31, 23, 59, 59),
      allDay: false,
    });
    // A floating UNTIL is read as UTC, the more inclusive reading.
    expect(parseRrule("FREQ=DAILY;UNTIL=20261231T235959").until).toEqual({
      ms: Date.UTC(2026, 11, 31, 23, 59, 59),
      allDay: false,
    });
  });

  it.each([
    ["FREQ=HOURLY", "FREQ=HOURLY"],
    ["FREQ=MINUTELY", "FREQ=MINUTELY;INTERVAL=30"],
    ["FREQ=SECONDLY", "FREQ=SECONDLY"],
    ["an unknown FREQ", "FREQ=FORTNIGHTLY"],
    ["no FREQ at all", "INTERVAL=2"],
    ["BYWEEKNO", "FREQ=YEARLY;BYWEEKNO=20"],
    ["BYYEARDAY", "FREQ=YEARLY;BYYEARDAY=100"],
    ["BYHOUR", "FREQ=DAILY;BYHOUR=9,13"],
    ["a malformed part", "FREQ=DAILY;NONSENSE"],
    ["a bad BYDAY", "FREQ=WEEKLY;BYDAY=FUNDAY"],
    ["a zero ordinal BYDAY", "FREQ=MONTHLY;BYDAY=0MO"],
    ["an ordinal BYDAY on a weekly rule", "FREQ=WEEKLY;BYDAY=2MO"],
    ["a bad BYMONTHDAY", "FREQ=MONTHLY;BYMONTHDAY=99"],
    ["a bad BYMONTH", "FREQ=YEARLY;BYMONTH=13"],
    ["BYSETPOS on a weekly rule", "FREQ=WEEKLY;BYSETPOS=1"],
    ["a bad INTERVAL", "FREQ=DAILY;INTERVAL=0"],
    ["a non-numeric COUNT", "FREQ=DAILY;COUNT=many"],
    ["a bad UNTIL", "FREQ=DAILY;UNTIL=soon"],
    ["both COUNT and UNTIL", "FREQ=DAILY;COUNT=3;UNTIL=20261231"],
    ["a bad WKST", "FREQ=WEEKLY;WKST=XX"],
  ])("throws CalDavError for %s", (_label, rule) => {
    expect(() => parseRrule(rule)).toThrow(CalDavError);
    expect(() => parseRrule(rule)).toThrow(/unsupported recurrence/);
  });
});

describe("seriesEndedBefore", () => {
  const windowStart = Date.parse("2026-10-26T00:00:00Z");

  it("is true for a series whose UNTIL is in the past", () => {
    expect(seriesEndedBefore("FREQ=HOURLY;UNTIL=20250101T000000Z", 0, 3_600_000, windowStart)).toBe(true);
  });

  it("is false for a series whose UNTIL is after the window starts", () => {
    expect(seriesEndedBefore("FREQ=DAILY;UNTIL=20271231T000000Z", 0, 0, windowStart)).toBe(false);
  });

  it("is true for a one-off COUNT=1 that already happened", () => {
    expect(seriesEndedBefore("FREQ=DAILY;COUNT=1", Date.parse("2026-01-01T00:00:00Z"), 1800_000, windowStart)).toBe(true);
  });

  it("is false for an open-ended series", () => {
    expect(seriesEndedBefore("FREQ=DAILY", 0, 0, windowStart)).toBe(false);
  });

  it("is false for an unparseable UNTIL, so the rule is still judged", () => {
    expect(seriesEndedBefore("FREQ=HOURLY;UNTIL=nonsense", 0, 0, windowStart)).toBe(false);
  });
});

describe("DAILY", () => {
  it("expands every day in the window, keeping the time and duration", () => {
    const result = busy(
      vevent([
        "UID:daily-1",
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T103000",
        "RRULE:FREQ=DAILY",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-10-30T00:00:00Z",
    );

    expect(result).toHaveLength(4); // 26th, 27th, 28th, 29th
    expect(result[0]).toEqual({ start: "2026-10-26T17:00:00.000Z", end: "2026-10-26T17:30:00.000Z" });
    for (const i of result) {
      expect(Date.parse(i.end) - Date.parse(i.start)).toBe(30 * 60_000);
    }
    expect(pacificTimes(result).every(t => t.endsWith("10:00"))).toBe(true);
  });

  it("honours INTERVAL", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T103000",
        "RRULE:FREQ=DAILY;INTERVAL=3",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-05T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-29", "2026-11-01", "2026-11-04"]);
  });

  it("stops at COUNT", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T103000",
        "RRULE:FREQ=DAILY;COUNT=3",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-30T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-27", "2026-10-28"]);
  });

  it("stops at UNTIL, inclusive of a DATE UNTIL's whole day", () => {
    const dateUntil = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T103000",
        "RRULE:FREQ=DAILY;UNTIL=20261028",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-30T00:00:00Z",
    );
    expect(dateUntil.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-27", "2026-10-28"]);

    const utcUntil = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T103000",
        "RRULE:FREQ=DAILY;UNTIL=20261027T180000Z",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-30T00:00:00Z",
    );
    expect(utcUntil.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-27"]);
  });

  it("returns only the occurrences inside a window in the middle of the series", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261001T100000",
        "DTEND;TZID=America/Los_Angeles:20261001T103000",
        "RRULE:FREQ=DAILY",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-10-28T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-27"]);
  });

  it("counts skipped occurrences toward COUNT, so a mid-series window is right", () => {
    // COUNT=5 from 2026-10-01 ends on the 5th, well before the window.
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261001T100000",
        "DTEND;TZID=America/Los_Angeles:20261001T103000",
        "RRULE:FREQ=DAILY;COUNT=5",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-10-28T00:00:00Z",
    );
    expect(result).toEqual([]);
  });
});

describe("WEEKLY", () => {
  it("expands a BYDAY list", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-02T00:00:00Z",
    );
    // Mon 26th, Wed 28th, Fri 30th.
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-28", "2026-10-30"]);
  });

  it("defaults to DTSTART's weekday when BYDAY is absent", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=WEEKLY",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-17T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16"]);
  });

  it("honours INTERVAL with WKST", () => {
    // Every other week on Monday and Thursday, weeks starting Monday.
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;WKST=MO",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-20T00:00:00Z",
    );
    // Week of Oct 26: Mon 26, Thu 29. Skip week of Nov 2.
    // Week of Nov 9: Mon 9, Thu 12. Skip week of Nov 16.
    expect(result.map(i => i.start.slice(0, 10))).toEqual([
      "2026-10-26", "2026-10-29", "2026-11-09", "2026-11-12",
    ]);
  });

  it("keeps the Pacific wall clock across a DST change", () => {
    // 2026-11-01 is the PDT -> PST change. A 10 AM weekly call must stay at
    // 10 AM: 17:00Z before, 18:00Z after. Reading it as a fixed offset would
    // drift it to 9 AM.
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-10T00:00:00Z",
    );
    expect(result.map(i => i.start)).toEqual([
      "2026-10-26T17:00:00.000Z", // PDT, UTC-7
      "2026-11-02T18:00:00.000Z", // PST, UTC-8
      "2026-11-09T18:00:00.000Z",
    ]);
    expect(pacificTimes(result).every(t => t.endsWith("10:00"))).toBe(true);
  });

  it("expands a floating recurring series in Pacific, DST included", () => {
    const result = busy(
      vevent([
        "DTSTART:20261026T100000",
        "DTEND:20261026T110000",
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-10T00:00:00Z",
    );
    expect(result.map(i => i.start)).toEqual([
      "2026-10-26T17:00:00.000Z",
      "2026-11-02T18:00:00.000Z",
      "2026-11-09T18:00:00.000Z",
    ]);
  });

  it("expands a Z-anchored series at the same UTC time, per RFC 5545", () => {
    // A UTC DTSTART recurs at the same UTC time (RFC 5545 3.8.5.3), so its
    // Pacific wall clock shifts by an hour across the DST change. That is the
    // spec's answer rather than a drift bug, and it avoids inventing a zone
    // the event never named.
    const result = busy(
      vevent(["DTSTART:20261026T170000Z", "DTEND:20261026T180000Z", "RRULE:FREQ=WEEKLY;BYDAY=MO"]),
      "2026-10-26T00:00:00Z",
      "2026-11-10T00:00:00Z",
    );
    expect(result.map(i => i.start)).toEqual([
      "2026-10-26T17:00:00.000Z",
      "2026-11-02T17:00:00.000Z",
      "2026-11-09T17:00:00.000Z",
    ]);
    // 17:00Z is 10 AM PDT before the change and 9 AM PST after it.
    expect(pacificTimes(result)).toEqual([
      "10/26/2026, 10:00",
      "11/02/2026, 09:00",
      "11/09/2026, 09:00",
    ]);
  });
});

describe("MONTHLY", () => {
  it("repeats DTSTART's day of month", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261015T100000",
        "DTEND;TZID=America/Los_Angeles:20261015T110000",
        "RRULE:FREQ=MONTHLY",
      ]),
      "2026-10-01T00:00:00Z",
      "2027-01-20T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual([
      "2026-10-15", "2026-11-15", "2026-12-15", "2027-01-15",
    ]);
  });

  it("skips a month that has no such day, per RFC 5545", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261231T100000",
        "DTEND;TZID=America/Los_Angeles:20261231T110000",
        "RRULE:FREQ=MONTHLY;BYMONTHDAY=31",
      ]),
      "2026-12-01T00:00:00Z",
      "2027-04-10T00:00:00Z",
    );
    // No 31st in February; January and March have one.
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-12-31", "2027-01-31", "2027-03-31"]);
  });

  it("expands an ordinal BYDAY like 2MO", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261012T100000",
        "DTEND;TZID=America/Los_Angeles:20261012T110000",
        "RRULE:FREQ=MONTHLY;BYDAY=2MO",
      ]),
      "2026-10-01T00:00:00Z",
      "2027-01-01T00:00:00Z",
    );
    // 2nd Monday: Oct 12, Nov 9, Dec 14.
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-12", "2026-11-09", "2026-12-14"]);
  });

  it("expands a negative ordinal BYDAY like -1FR", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261030T100000",
        "DTEND;TZID=America/Los_Angeles:20261030T110000",
        "RRULE:FREQ=MONTHLY;BYDAY=-1FR",
      ]),
      "2026-10-01T00:00:00Z",
      "2027-01-05T00:00:00Z",
    );
    // Last Friday: Oct 30, Nov 27, Dec 25.
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-30", "2026-11-27", "2026-12-25"]);
  });

  it("expands a negative BYMONTHDAY", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261031T100000",
        "DTEND;TZID=America/Los_Angeles:20261031T110000",
        "RRULE:FREQ=MONTHLY;BYMONTHDAY=-1",
      ]),
      "2026-10-01T00:00:00Z",
      "2027-01-05T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-31", "2026-11-30", "2026-12-31"]);
  });

  it("applies BYSETPOS to pick the last matching weekday of the month", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261030T100000",
        "DTEND;TZID=America/Los_Angeles:20261030T110000",
        "RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1",
      ]),
      "2026-10-01T00:00:00Z",
      "2027-01-05T00:00:00Z",
    );
    // Last weekday: Fri Oct 30, Mon Nov 30, Thu Dec 31.
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-30", "2026-11-30", "2026-12-31"]);
  });

  it("honours INTERVAL", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261015T100000",
        "DTEND;TZID=America/Los_Angeles:20261015T110000",
        "RRULE:FREQ=MONTHLY;INTERVAL=2",
      ]),
      "2026-10-01T00:00:00Z",
      "2027-03-01T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-15", "2026-12-15", "2027-02-15"]);
  });
});

describe("YEARLY", () => {
  it("repeats DTSTART's month and day", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=YEARLY",
      ]),
      "2026-01-01T00:00:00Z",
      "2029-01-01T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2027-10-26", "2028-10-26"]);
  });

  it("expands BYMONTH with an ordinal BYDAY", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261112T100000",
        "DTEND;TZID=America/Los_Angeles:20261112T110000",
        "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=2TH",
      ]),
      "2026-01-01T00:00:00Z",
      "2029-01-01T00:00:00Z",
    );
    // 2nd Thursday of November: Nov 12 2026, Nov 11 2027, Nov 9 2028.
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-11-12", "2027-11-11", "2028-11-09"]);
  });

  it("expands several BYMONTH values in one year", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20260315T100000",
        "DTEND;TZID=America/Los_Angeles:20260315T110000",
        "RRULE:FREQ=YEARLY;BYMONTH=3,9",
      ]),
      "2026-01-01T00:00:00Z",
      "2027-04-01T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-03-15", "2026-09-15", "2027-03-15"]);
  });

  it("honours INTERVAL", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=YEARLY;INTERVAL=2",
      ]),
      "2026-01-01T00:00:00Z",
      "2031-01-01T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2028-10-26", "2030-10-26"]);
  });
});

describe("EXDATE", () => {
  it("removes the named occurrences", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=DAILY",
        "EXDATE;TZID=America/Los_Angeles:20261027T100000",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-10-30T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-28", "2026-10-29"]);
  });

  it("accepts several values on one line and several EXDATE lines", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=DAILY",
        "EXDATE;TZID=America/Los_Angeles:20261027T100000,20261028T100000",
        "EXDATE;TZID=America/Los_Angeles:20261029T100000",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-10-31T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-30"]);
  });

  it("accepts a UTC EXDATE", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=DAILY",
        "EXDATE:20261027T170000Z", // 10 AM PDT
      ]),
      "2026-10-26T00:00:00Z",
      "2026-10-29T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-28"]);
  });

  it("accepts a VALUE=DATE EXDATE on an all-day series", () => {
    const result = busy(
      vevent([
        "DTSTART;VALUE=DATE:20261026",
        "DTEND;VALUE=DATE:20261027",
        "RRULE:FREQ=DAILY",
        "EXDATE;VALUE=DATE:20261027",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-10-30T00:00:00Z",
    );
    expect(result.map(i => i.start)).toEqual([
      "2026-10-26T07:00:00.000Z",
      "2026-10-28T07:00:00.000Z",
      "2026-10-29T07:00:00.000Z",
    ]);
  });
});

describe("RDATE", () => {
  it("adds an occurrence outside the rule", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
        "RDATE;TZID=America/Los_Angeles:20261028T100000", // a Wednesday
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-02T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-28"]);
  });

  it("does not add an RDATE that EXDATE also names", () => {
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20261026T100000",
        "DTEND;TZID=America/Los_Angeles:20261026T110000",
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
        "RDATE;TZID=America/Los_Angeles:20261028T100000",
        "EXDATE;TZID=America/Los_Angeles:20261028T100000",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-02T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26"]);
  });
});

describe("RECURRENCE-ID overrides", () => {
  const series = [
    "UID:series-1@example.com",
    "DTSTART;TZID=America/Los_Angeles:20261026T100000",
    "DTEND;TZID=America/Los_Angeles:20261026T110000",
    "RRULE:FREQ=DAILY",
  ];

  it("replaces the instance with the override's own time", () => {
    const result = busy(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT", ...series, "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:series-1@example.com",
        "RECURRENCE-ID;TZID=America/Los_Angeles:20261027T100000",
        "DTSTART;TZID=America/Los_Angeles:20261027T140000",
        "DTEND;TZID=America/Los_Angeles:20261027T150000",
        "END:VEVENT",
        "END:VCALENDAR",
      ],
      "2026-10-26T00:00:00Z",
      "2026-10-29T00:00:00Z",
    );

    // The 27th is busy at 2 PM, not 10 AM, and only once.
    expect(result.map(i => i.start)).toEqual([
      "2026-10-26T17:00:00.000Z",
      "2026-10-27T21:00:00.000Z", // 2 PM PDT
      "2026-10-28T17:00:00.000Z",
    ]);
  });

  it("removes the instance when the override is cancelled", () => {
    const result = busy(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT", ...series, "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:series-1@example.com",
        "RECURRENCE-ID;TZID=America/Los_Angeles:20261027T100000",
        "DTSTART;TZID=America/Los_Angeles:20261027T100000",
        "DTEND;TZID=America/Los_Angeles:20261027T110000",
        "STATUS:CANCELLED",
        "END:VEVENT",
        "END:VCALENDAR",
      ],
      "2026-10-26T00:00:00Z",
      "2026-10-29T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-28"]);
  });

  it("removes the instance when the override is transparent", () => {
    const result = busy(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT", ...series, "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:series-1@example.com",
        "RECURRENCE-ID;TZID=America/Los_Angeles:20261027T100000",
        "DTSTART;TZID=America/Los_Angeles:20261027T100000",
        "DTEND;TZID=America/Los_Angeles:20261027T110000",
        "TRANSP:TRANSPARENT",
        "END:VEVENT",
        "END:VCALENDAR",
      ],
      "2026-10-26T00:00:00Z",
      "2026-10-29T00:00:00Z",
    );
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-28"]);
  });

  it("only overrides the series with the matching UID", () => {
    const result = busy(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT", ...series, "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:a-different-series@example.com",
        "RECURRENCE-ID;TZID=America/Los_Angeles:20261027T100000",
        "DTSTART;TZID=America/Los_Angeles:20261027T100000",
        "DTEND;TZID=America/Los_Angeles:20261027T110000",
        "STATUS:CANCELLED",
        "END:VEVENT",
        "END:VCALENDAR",
      ],
      "2026-10-26T00:00:00Z",
      "2026-10-29T00:00:00Z",
    );
    // The cancellation belongs to another series, so the 27th is still busy.
    expect(result.map(i => i.start.slice(0, 10))).toEqual(["2026-10-26", "2026-10-27", "2026-10-28"]);
  });
});

describe("all-day recurring series", () => {
  it("makes each occurrence busy for its whole Pacific day", () => {
    const result = busy(
      vevent([
        "DTSTART;VALUE=DATE:20261026",
        "DTEND;VALUE=DATE:20261027",
        "RRULE:FREQ=WEEKLY;BYDAY=MO",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-11-10T00:00:00Z",
    );
    expect(result).toEqual([
      { start: "2026-10-26T07:00:00.000Z", end: "2026-10-27T07:00:00.000Z" }, // PDT
      { start: "2026-11-02T08:00:00.000Z", end: "2026-11-03T08:00:00.000Z" }, // PST
      { start: "2026-11-09T08:00:00.000Z", end: "2026-11-10T08:00:00.000Z" },
    ]);
  });

  it("keeps a multi-day all-day series multi-day", () => {
    const result = busy(
      vevent([
        "DTSTART;VALUE=DATE:20261026",
        "DTEND;VALUE=DATE:20261029", // three days
        "RRULE:FREQ=MONTHLY",
      ]),
      "2026-10-01T00:00:00Z",
      "2026-12-05T00:00:00Z",
    );
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({ start: "2026-10-26T07:00:00.000Z", end: "2026-10-29T07:00:00.000Z" });
    expect(result[1]).toEqual({ start: "2026-11-26T08:00:00.000Z", end: "2026-11-29T08:00:00.000Z" });
  });
});

describe("unsupported rules fail closed", () => {
  it("throws when a live series uses an unsupported FREQ", () => {
    expect(() =>
      busy(
        vevent([
          "DTSTART;TZID=America/Los_Angeles:20261026T100000",
          "DTEND;TZID=America/Los_Angeles:20261026T103000",
          "RRULE:FREQ=HOURLY;INTERVAL=2",
        ]),
        "2026-10-26T00:00:00Z",
        "2026-10-30T00:00:00Z",
      ),
    ).toThrow(CalDavError);
  });

  it("throws for BYWEEKNO and BYYEARDAY", () => {
    for (const rule of ["FREQ=YEARLY;BYWEEKNO=20", "FREQ=YEARLY;BYYEARDAY=100"]) {
      expect(() =>
        busy(
          vevent([
            "DTSTART;TZID=America/Los_Angeles:20261026T100000",
            "DTEND;TZID=America/Los_Angeles:20261026T103000",
            `RRULE:${rule}`,
          ]),
          "2026-10-26T00:00:00Z",
          "2026-10-30T00:00:00Z",
        ),
      ).toThrow(CalDavError);
    }
  });

  it("throws for a plainly malformed rule", () => {
    expect(() =>
      busy(
        vevent([
          "DTSTART;TZID=America/Los_Angeles:20261026T100000",
          "DTEND;TZID=America/Los_Angeles:20261026T103000",
          "RRULE:this is not a rule",
        ]),
        "2026-10-26T00:00:00Z",
        "2026-10-30T00:00:00Z",
      ),
    ).toThrow(CalDavError);
  });

  it("skips an unsupported series that already ended, rather than failing", () => {
    // An old FREQ=HOURLY experiment from last year cannot touch this window,
    // so it must not close the calendar.
    const result = busy(
      vevent([
        "DTSTART;TZID=America/Los_Angeles:20250101T100000",
        "DTEND;TZID=America/Los_Angeles:20250101T103000",
        "RRULE:FREQ=HOURLY;UNTIL=20250102T000000Z",
      ]),
      "2026-10-26T00:00:00Z",
      "2026-10-30T00:00:00Z",
    );
    expect(result).toEqual([]);
  });

  it("never leaks an event detail in the thrown message", () => {
    try {
      busy(
        vevent([
          "SUMMARY:Private surgery appointment",
          "DTSTART;TZID=America/Los_Angeles:20261026T100000",
          "DTEND;TZID=America/Los_Angeles:20261026T103000",
          "RRULE:FREQ=HOURLY",
        ]),
        "2026-10-26T00:00:00Z",
        "2026-10-30T00:00:00Z",
      );
      throw new Error("expected a throw");
    } catch (e) {
      expect(e).toBeInstanceOf(CalDavError);
      expect((e as Error).message).not.toContain("surgery");
    }
  });
});

describe("expanded series against the slot rules", () => {
  it("withholds every slot a weekly series covers, not just the first", () => {
    // This is the bug: only the 26th used to be blocked, so the 2nd and the
    // 9th were offered on top of a standing weekly call.
    const ics = vevent([
      "DTSTART;TZID=America/Los_Angeles:20261026T100000",
      "DTEND;TZID=America/Los_Angeles:20261026T110000",
      "RRULE:FREQ=WEEKLY;BYDAY=MO",
    ]).join("\r\n");
    const from = new Date("2026-10-20T00:00:00Z");
    const to = new Date("2026-11-20T00:00:00Z");
    const busyList = parseBusyFromIcs(ics, { from, to });
    const now = new Date("2026-10-20T12:00:00Z");

    for (const date of ["2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16"]) {
      const times = generateOpenSlots({ fromDate: date, toDate: date, now, busy: busyList }).map(s => s.time);
      expect(times).not.toContain("10:00");
      expect(times).not.toContain("10:30");
    }
    // And the exact instants cannot be booked.
    expect(isSlotBookable("2026-10-26T17:00:00.000Z", now, busyList)).toBe(false);
    expect(isSlotBookable("2026-11-02T18:00:00.000Z", now, busyList)).toBe(false);
  });

  it("leaves a weekday the series does not cover open", () => {
    const ics = vevent([
      "DTSTART;TZID=America/Los_Angeles:20261026T100000",
      "DTEND;TZID=America/Los_Angeles:20261026T110000",
      "RRULE:FREQ=WEEKLY;BYDAY=MO",
    ]).join("\r\n");
    const busyList = parseBusyFromIcs(ics, {
      from: new Date("2026-10-20T00:00:00Z"),
      to: new Date("2026-11-20T00:00:00Z"),
    });
    const times = generateOpenSlots({
      fromDate: "2026-10-27",
      toDate: "2026-10-27",
      now: new Date("2026-10-20T12:00:00Z"),
      busy: busyList,
    }).map(s => s.time);
    expect(times).toContain("10:00");
  });
});
