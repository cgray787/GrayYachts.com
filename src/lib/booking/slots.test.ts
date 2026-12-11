import { describe, expect, it } from "vitest";
import {
  MAX_DAYS_AHEAD,
  NOTICE_MINUTES,
  SLOT_MINUTES,
  TZ,
  addDays,
  closeMinutesFor,
  generateOpenSlots,
  isSlotBookable,
  pacificDateOf,
  pacificWallClockToUtc,
} from "./slots";

/** 2026-11-01 is the PDT -> PST change, so these two weeks straddle it. */
const PDT_MONDAY = "2026-10-26"; // PDT, UTC-7
const PST_MONDAY = "2026-11-02"; // PST, UTC-8

/** A fixed "now" well before the windows under test. */
const now = (iso: string) => new Date(iso);

function timesOn(date: string, nowAt: string, busy: { start: string; end: string }[] = []) {
  return generateOpenSlots({ fromDate: date, toDate: date, now: now(nowAt), busy }).map(s => s.time);
}

describe("constants", () => {
  it("are the published rules", () => {
    expect(SLOT_MINUTES).toBe(30);
    expect(NOTICE_MINUTES).toBe(120);
    expect(MAX_DAYS_AHEAD).toBe(60);
    expect(TZ).toBe("America/Los_Angeles");
  });
});

describe("business hours", () => {
  it("runs a weekday from 9:00 to a last start of 4:30 PM", () => {
    const times = timesOn(PDT_MONDAY, "2026-10-20T12:00:00Z");
    expect(times[0]).toBe("09:00");
    expect(times[times.length - 1]).toBe("16:30");
    expect(times).toHaveLength(16); // 9:00 AM to 4:30 PM inclusive
    expect(times).not.toContain("17:00");
    expect(times).not.toContain("08:30");
  });

  it("runs Saturday from 9:00 to a last start of 11:30 AM", () => {
    const times = timesOn("2026-10-31", "2026-10-20T12:00:00Z"); // Saturday
    expect(times).toEqual(["09:00", "09:30", "10:00", "10:30", "11:00", "11:30"]);
    expect(times).not.toContain("12:00");
  });

  it("has no slots on Sunday", () => {
    expect(timesOn("2026-11-01", "2026-10-20T12:00:00Z")).toEqual([]); // Sunday
    expect(closeMinutesFor("2026-11-01")).toBeNull();
  });

  it("labels slots in 12 hour Pacific form", () => {
    const slots = generateOpenSlots({
      fromDate: PDT_MONDAY,
      toDate: PDT_MONDAY,
      now: now("2026-10-20T12:00:00Z"),
    });
    expect(slots[0]).toMatchObject({ date: PDT_MONDAY, time: "09:00", label: "9:00 AM" });
    expect(slots[1].label).toBe("9:30 AM");
    expect(slots[slots.length - 1].label).toBe("4:30 PM");
  });
});

describe("two hour notice", () => {
  // 2026-10-26 09:00 PDT === 16:00Z. A "now" of 14:00Z is exactly 120 minutes
  // before it; 14:01Z is 119 minutes.
  it("allows a slot exactly now + 120 minutes", () => {
    expect(timesOn(PDT_MONDAY, "2026-10-26T14:00:00Z")).toContain("09:00");
  });

  it("rejects a slot at now + 119 minutes", () => {
    expect(timesOn(PDT_MONDAY, "2026-10-26T14:01:00Z")).not.toContain("09:00");
  });

  it("still offers later slots the same day", () => {
    const times = timesOn(PDT_MONDAY, "2026-10-26T14:01:00Z");
    expect(times[0]).toBe("09:30");
  });

  it("applies the same boundary through isSlotBookable", () => {
    const start = "2026-10-26T16:00:00.000Z";
    expect(isSlotBookable(start, now("2026-10-26T14:00:00Z"))).toBe(true);
    expect(isSlotBookable(start, now("2026-10-26T14:01:00Z"))).toBe(false);
  });
});

describe("60 day cap", () => {
  const nowISO = "2026-10-20T12:00:00Z";
  const today = pacificDateOf(now(nowISO));

  it("includes the 60th day out and excludes the 61st", () => {
    const last = addDays(today, MAX_DAYS_AHEAD);
    const past = addDays(today, MAX_DAYS_AHEAD + 1);
    const slots = generateOpenSlots({ fromDate: today, toDate: past, now: now(nowISO) });
    const dates = new Set(slots.map(s => s.date));
    expect(dates.has(past)).toBe(false);
    // The 60th day out only has slots if it is not a Sunday.
    if (closeMinutesFor(last) !== null) expect(dates.has(last)).toBe(true);
  });

  it("rejects a start beyond the cap in isSlotBookable", () => {
    const beyond = addDays(today, MAX_DAYS_AHEAD + 1);
    const start = pacificWallClockToUtc(beyond, 10 * 60).toISOString();
    expect(isSlotBookable(start, now(nowISO))).toBe(false);
  });

  it("never returns a date before today", () => {
    const slots = generateOpenSlots({
      fromDate: "2026-09-01",
      toDate: addDays(today, 3),
      now: now(nowISO),
    });
    for (const s of slots) expect(s.date >= today).toBe(true);
  });
});

describe("busy overlap", () => {
  const nowISO = "2026-10-20T12:00:00Z";

  it("removes a slot fully covered by a busy block", () => {
    // 10:00-10:30 PDT === 17:00-17:30Z
    const times = timesOn(PDT_MONDAY, nowISO, [
      { start: "2026-10-26T17:00:00Z", end: "2026-10-26T17:30:00Z" },
    ]);
    expect(times).not.toContain("10:00");
    expect(times).toContain("09:30");
    expect(times).toContain("10:30");
  });

  it("removes both slots a partial overlap touches", () => {
    // 10:15-10:45 PDT === 17:15-17:45Z straddles the 10:00 and 10:30 slots.
    const times = timesOn(PDT_MONDAY, nowISO, [
      { start: "2026-10-26T17:15:00Z", end: "2026-10-26T17:45:00Z" },
    ]);
    expect(times).not.toContain("10:00");
    expect(times).not.toContain("10:30");
    expect(times).toContain("09:30");
    expect(times).toContain("11:00");
  });

  it("does not treat a touching edge as an overlap", () => {
    // A block ending exactly at 10:00 and one starting exactly at 10:30 leave
    // the 10:00 slot bookable.
    const times = timesOn(PDT_MONDAY, nowISO, [
      { start: "2026-10-26T16:30:00Z", end: "2026-10-26T17:00:00Z" },
      { start: "2026-10-26T17:30:00Z", end: "2026-10-26T18:00:00Z" },
    ]);
    expect(times).toContain("10:00");
    expect(times).not.toContain("09:30");
    expect(times).not.toContain("10:30");
  });

  it("clears a whole day when a block spans business hours", () => {
    expect(
      timesOn(PDT_MONDAY, nowISO, [{ start: "2026-10-26T15:00:00Z", end: "2026-10-27T01:00:00Z" }]),
    ).toEqual([]);
  });

  it("ignores a malformed or zero-length busy block", () => {
    const times = timesOn(PDT_MONDAY, nowISO, [
      { start: "not-a-date", end: "2026-10-26T17:30:00Z" },
      { start: "2026-10-26T17:00:00Z", end: "2026-10-26T17:00:00Z" },
    ]);
    expect(times).toContain("10:00");
  });

  it("blocks the exact start through isSlotBookable", () => {
    const start = "2026-10-26T17:00:00.000Z";
    expect(isSlotBookable(start, now(nowISO))).toBe(true);
    expect(
      isSlotBookable(start, now(nowISO), [{ start: "2026-10-26T17:15:00Z", end: "2026-10-26T18:00:00Z" }]),
    ).toBe(false);
    // Touching the end of the slot is not a conflict.
    expect(
      isSlotBookable(start, now(nowISO), [{ start: "2026-10-26T17:30:00Z", end: "2026-10-26T18:00:00Z" }]),
    ).toBe(true);
  });
});

describe("daylight saving time", () => {
  it("maps 9 AM Pacific to 16:00Z under PDT and 17:00Z under PST", () => {
    expect(pacificWallClockToUtc(PDT_MONDAY, 9 * 60).toISOString()).toBe("2026-10-26T16:00:00.000Z");
    expect(pacificWallClockToUtc(PST_MONDAY, 9 * 60).toISOString()).toBe("2026-11-02T17:00:00.000Z");
  });

  it("emits the same wall-clock times either side of the change", () => {
    const beforeDst = timesOn(PDT_MONDAY, "2026-10-20T12:00:00Z");
    const afterDst = timesOn(PST_MONDAY, "2026-10-20T12:00:00Z");
    expect(afterDst).toEqual(beforeDst);
  });

  it("puts the first slot at the right instant on each side", () => {
    const before = generateOpenSlots({ fromDate: PDT_MONDAY, toDate: PDT_MONDAY, now: now("2026-10-20T12:00:00Z") });
    const after = generateOpenSlots({ fromDate: PST_MONDAY, toDate: PST_MONDAY, now: now("2026-10-20T12:00:00Z") });
    expect(before[0].start).toBe("2026-10-26T16:00:00.000Z");
    expect(after[0].start).toBe("2026-11-02T17:00:00.000Z");
  });

  it("handles the March 2027 change: Saturday PST, Monday PDT, Sunday closed", () => {
    const nowISO = "2027-03-01T12:00:00Z";
    const saturday = generateOpenSlots({ fromDate: "2027-03-13", toDate: "2027-03-13", now: now(nowISO) });
    const sunday = generateOpenSlots({ fromDate: "2027-03-14", toDate: "2027-03-14", now: now(nowISO) });
    const monday = generateOpenSlots({ fromDate: "2027-03-15", toDate: "2027-03-15", now: now(nowISO) });

    // 2027-03-14 is the PST -> PDT change.
    expect(saturday[0].start).toBe("2027-03-13T17:00:00.000Z"); // PST, UTC-8
    expect(saturday[saturday.length - 1].time).toBe("11:30");
    expect(sunday).toEqual([]);
    expect(monday[0].start).toBe("2027-03-15T16:00:00.000Z"); // PDT, UTC-7
    expect(monday[0].time).toBe("09:00");
  });

  it("is independent of the visitor time zone", () => {
    // generateOpenSlots takes instants and formats through Intl with an
    // explicit zone, so process.env.TZ cannot change the answer. Assert the
    // values are absolute rather than mutating global state.
    const slots = generateOpenSlots({ fromDate: PST_MONDAY, toDate: PST_MONDAY, now: now("2026-10-20T12:00:00Z") });
    expect(slots[0]).toMatchObject({
      start: "2026-11-02T17:00:00.000Z",
      date: "2026-11-02",
      time: "09:00",
      label: "9:00 AM",
    });
    expect(pacificDateOf(new Date("2026-11-03T04:00:00Z"))).toBe("2026-11-02"); // still the 2nd in Pacific
  });
});

describe("isSlotBookable boundaries", () => {
  const nowISO = "2026-10-20T12:00:00Z";

  it("rejects a start off the 30 minute grid", () => {
    expect(isSlotBookable("2026-10-26T16:15:00.000Z", now(nowISO))).toBe(false);
  });

  it("rejects a start outside business hours", () => {
    expect(isSlotBookable(pacificWallClockToUtc(PDT_MONDAY, 8 * 60 + 30).toISOString(), now(nowISO))).toBe(false);
    expect(isSlotBookable(pacificWallClockToUtc(PDT_MONDAY, 17 * 60).toISOString(), now(nowISO))).toBe(false);
  });

  it("rejects Saturday afternoon and all of Sunday", () => {
    expect(isSlotBookable(pacificWallClockToUtc("2026-10-31", 11 * 60 + 30).toISOString(), now(nowISO))).toBe(true);
    expect(isSlotBookable(pacificWallClockToUtc("2026-10-31", 12 * 60).toISOString(), now(nowISO))).toBe(false);
    expect(isSlotBookable(pacificWallClockToUtc("2026-11-01", 10 * 60).toISOString(), now(nowISO))).toBe(false);
  });

  it("rejects a malformed start", () => {
    expect(isSlotBookable("not-a-date", now(nowISO))).toBe(false);
    expect(isSlotBookable("", now(nowISO))).toBe(false);
  });
});
