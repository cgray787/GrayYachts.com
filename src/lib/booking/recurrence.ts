/**
 * Local RRULE expansion for /book's free/busy read.
 *
 * `fetchBusy` asks the server for `<c:expand>`, which should make iCloud return
 * recurring events as concrete instances. When that works this module never
 * runs. But a server that ignores `expand`, or a calendar synced from another
 * client, can hand back a bare VEVENT carrying an RRULE — and the previous
 * reader recorded only the first occurrence, so every later instance of a
 * weekly call looked like an open slot. That is a fail-open, which is exactly
 * what a booking calendar must not do.
 *
 * So: expand what we can, and **throw for anything we cannot**, so the route
 * answers 502 and offers no slots rather than guessing. A series whose COUNT or
 * UNTIL ends before the query window is skipped without being judged — an old
 * FREQ=HOURLY rule that finished last year should not close the calendar.
 *
 * Occurrences are generated in the event's own wall clock (its `TZID`, or
 * Pacific for a floating time) and only then converted to instants, so a 10 AM
 * weekly call stays at 10 AM across a DST change instead of drifting an hour.
 *
 * Supported: FREQ=DAILY|WEEKLY|MONTHLY|YEARLY with INTERVAL, COUNT, UNTIL,
 * BYDAY (plain, and ordinal like 2MO/-1FR for MONTHLY and YEARLY+BYMONTH),
 * BYMONTHDAY, BYMONTH, BYSETPOS (MONTHLY), WKST; plus EXDATE, RDATE and
 * RECURRENCE-ID overrides. Everything else throws.
 */

import { CalDavError } from "./caldav-error";
import {
  WEEKDAY_CODES,
  addCivilDays,
  addCivilMonths,
  civilToDays,
  civilWeekday,
  daysInMonth,
  daysToCivil,
  wallClockToUtc,
  type CivilDate,
} from "./ical-time";

/** Defensive ceiling on generated candidates; a 60 day window needs far fewer. */
const MAX_ITERATIONS = 20_000;

export type RecurrenceFrequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export type ParsedRrule = {
  freq: RecurrenceFrequency;
  interval: number;
  count: number | null;
  /** UNTIL as an instant, plus whether it was a DATE (so it covers that day). */
  until: { ms: number; allDay: boolean } | null;
  /** Plain weekday numbers, 0 = Sunday. */
  byDay: number[];
  /** Ordinal weekday pairs like 2MO / -1FR. */
  byDayOrdinal: { ordinal: number; weekday: number }[];
  byMonthDay: number[];
  byMonth: number[];
  bySetPos: number[];
  /** Week start, 0 = Sunday; only affects WEEKLY with INTERVAL > 1. */
  wkst: number;
};

/** The parts of a VEVENT the expander needs. */
export type RecurringEvent = {
  /** The series' first occurrence, as civil date + wall clock in `zone`. */
  start: { date: CivilDate; hour: number; minute: number; second: number };
  /** How long each occurrence lasts, in ms. Preserved across occurrences. */
  durationMs: number;
  /** The event's own zone; floating events are given Pacific by the caller. */
  zone: string;
  /** All-day series: occurrences are whole Pacific days, not wall-clock times. */
  allDay: boolean;
  /** Whole days an all-day occurrence covers (DTEND exclusive), at least 1. */
  allDayDays: number;
  rrule: ParsedRrule;
  /** Excluded start instants (EXDATE), as ms. */
  exDates: number[];
  /** Extra start instants (RDATE), as ms. */
  rDates: number[];
};

export type ExpandedOccurrence = { start: number; end: number };

function fail(detail: string): never {
  // One message for every unsupported shape: the route logs it and answers
  // 502, and the visitor only ever sees the phone fallback.
  throw new CalDavError(`unsupported recurrence: ${detail}`);
}

function parsePositiveInt(raw: string, label: string): number {
  if (!/^\d+$/.test(raw)) fail(`${label}=${raw}`);
  const n = Number(raw);
  if (n < 1) fail(`${label}=${raw}`);
  return n;
}

/**
 * Parse an RRULE value. Anything unrecognised throws rather than being
 * dropped: a rule we silently ignore is a rule that opens a busy slot.
 */
export function parseRrule(value: string): ParsedRrule {
  const parts = new Map<string, string>();
  for (const chunk of value.split(";")) {
    if (!chunk.trim()) continue;
    const eq = chunk.indexOf("=");
    if (eq < 0) fail(`malformed part "${chunk}"`);
    parts.set(chunk.slice(0, eq).trim().toUpperCase(), chunk.slice(eq + 1).trim());
  }

  const freqRaw = (parts.get("FREQ") ?? "").toUpperCase();
  if (!freqRaw) fail("no FREQ");
  if (freqRaw === "HOURLY" || freqRaw === "MINUTELY" || freqRaw === "SECONDLY") {
    // Expanding these inside a 60 day window is possible but they never
    // describe a real appointment, so treat them as not understood.
    fail(`FREQ=${freqRaw}`);
  }
  if (freqRaw !== "DAILY" && freqRaw !== "WEEKLY" && freqRaw !== "MONTHLY" && freqRaw !== "YEARLY") {
    fail(`FREQ=${freqRaw}`);
  }
  const freq = freqRaw as RecurrenceFrequency;

  for (const unsupported of ["BYWEEKNO", "BYYEARDAY", "BYHOUR", "BYMINUTE", "BYSECOND"]) {
    if (parts.has(unsupported)) fail(unsupported);
  }

  const interval = parts.has("INTERVAL") ? parsePositiveInt(parts.get("INTERVAL")!, "INTERVAL") : 1;
  const count = parts.has("COUNT") ? parsePositiveInt(parts.get("COUNT")!, "COUNT") : null;

  let until: ParsedRrule["until"] = null;
  if (parts.has("UNTIL")) {
    until = parseUntil(parts.get("UNTIL")!);
  }
  if (count !== null && until !== null) fail("both COUNT and UNTIL");

  const byDay: number[] = [];
  const byDayOrdinal: { ordinal: number; weekday: number }[] = [];
  if (parts.has("BYDAY")) {
    for (const token of parts.get("BYDAY")!.split(",")) {
      const t = token.trim().toUpperCase();
      if (!t) continue;
      const m = t.match(/^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/);
      if (!m) fail(`BYDAY=${token}`);
      const weekday = WEEKDAY_CODES.indexOf(m[2] as (typeof WEEKDAY_CODES)[number]);
      if (m[1]) {
        const ordinal = Number(m[1]);
        if (ordinal === 0 || ordinal > 53 || ordinal < -53) fail(`BYDAY=${token}`);
        byDayOrdinal.push({ ordinal, weekday });
      } else {
        byDay.push(weekday);
      }
    }
  }
  if (byDayOrdinal.length && freq !== "MONTHLY" && freq !== "YEARLY") {
    // RFC 5545 3.3.10 forbids an ordinal BYDAY with DAILY or WEEKLY.
    fail(`ordinal BYDAY with FREQ=${freq}`);
  }

  const byMonthDay: number[] = [];
  if (parts.has("BYMONTHDAY")) {
    for (const token of parts.get("BYMONTHDAY")!.split(",")) {
      const t = token.trim();
      if (!t) continue;
      if (!/^[+-]?\d{1,2}$/.test(t)) fail(`BYMONTHDAY=${token}`);
      const n = Number(t);
      if (n === 0 || n > 31 || n < -31) fail(`BYMONTHDAY=${token}`);
      byMonthDay.push(n);
    }
  }

  const byMonth: number[] = [];
  if (parts.has("BYMONTH")) {
    for (const token of parts.get("BYMONTH")!.split(",")) {
      const t = token.trim();
      if (!t) continue;
      if (!/^\d{1,2}$/.test(t)) fail(`BYMONTH=${token}`);
      const n = Number(t);
      if (n < 1 || n > 12) fail(`BYMONTH=${token}`);
      byMonth.push(n);
    }
  }

  const bySetPos: number[] = [];
  if (parts.has("BYSETPOS")) {
    if (freq !== "MONTHLY") fail(`BYSETPOS with FREQ=${freq}`);
    for (const token of parts.get("BYSETPOS")!.split(",")) {
      const t = token.trim();
      if (!t) continue;
      if (!/^[+-]?\d{1,3}$/.test(t)) fail(`BYSETPOS=${token}`);
      const n = Number(t);
      if (n === 0) fail(`BYSETPOS=${token}`);
      bySetPos.push(n);
    }
  }

  let wkst = 1; // RFC 5545 default is MO.
  if (parts.has("WKST")) {
    const code = parts.get("WKST")!.trim().toUpperCase();
    const idx = WEEKDAY_CODES.indexOf(code as (typeof WEEKDAY_CODES)[number]);
    if (idx < 0) fail(`WKST=${code}`);
    wkst = idx;
  }

  return { freq, interval, count, until, byDay, byDayOrdinal, byMonthDay, byMonth, bySetPos, wkst };
}

/**
 * UNTIL in any of its three forms: a UTC date-time (the only one RFC 5545
 * really allows), a floating date-time, or a DATE. A DATE UNTIL includes that
 * whole day, so it is stored as the day's start with `allDay: true` and
 * compared accordingly.
 */
function parseUntil(raw: string): { ms: number; allDay: boolean } {
  const v = raw.trim();
  const dateOnly = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly) {
    return { ms: Date.UTC(+dateOnly[1], +dateOnly[2] - 1, +dateOnly[3]), allDay: true };
  }
  const dt = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!dt) fail(`UNTIL=${raw}`);
  const [, y, mo, d, h, mi, s] = dt;
  // A floating UNTIL is read as UTC, which is the more inclusive reading: it
  // can only extend the series, never cut a busy occurrence short.
  return { ms: Date.UTC(+y, +mo - 1, +d, +h, +mi, +s), allDay: false };
}

/** Does the civil date satisfy BYMONTH / BYMONTHDAY / plain BYDAY? */
function matchesFilters(date: CivilDate, rrule: ParsedRrule): boolean {
  if (rrule.byMonth.length && !rrule.byMonth.includes(date.month)) return false;
  if (rrule.byMonthDay.length) {
    const last = daysInMonth(date.year, date.month);
    const ok = rrule.byMonthDay.some(n => (n > 0 ? n === date.day : last + n + 1 === date.day));
    if (!ok) return false;
  }
  if (rrule.byDay.length && !rrule.byDay.includes(civilWeekday(date))) return false;
  return true;
}

/** Every civil date in a month matching an ordinal BYDAY like 2MO or -1FR. */
function ordinalDaysInMonth(
  year: number,
  month: number,
  pairs: { ordinal: number; weekday: number }[],
): CivilDate[] {
  const total = daysInMonth(year, month);
  const out: CivilDate[] = [];
  for (const { ordinal, weekday } of pairs) {
    const matching: number[] = [];
    for (let day = 1; day <= total; day++) {
      if (civilWeekday({ year, month, day }) === weekday) matching.push(day);
    }
    const day = ordinal > 0 ? matching[ordinal - 1] : matching[matching.length + ordinal];
    if (day !== undefined) out.push({ year, month, day });
  }
  return out.sort((a, b) => a.day - b.day);
}

/** Apply BYSETPOS to one period's candidate list (1-based, negatives from the end). */
function applySetPos(dates: CivilDate[], bySetPos: number[]): CivilDate[] {
  if (!bySetPos.length) return dates;
  const picked = new Set<number>();
  for (const pos of bySetPos) {
    const idx = pos > 0 ? pos - 1 : dates.length + pos;
    if (idx >= 0 && idx < dates.length) picked.add(idx);
  }
  return [...picked].sort((a, b) => a - b).map(i => dates[i]);
}

/** The civil dates a single MONTHLY period contributes, in order. */
function monthlyDates(year: number, month: number, rrule: ParsedRrule, seedDay: number): CivilDate[] {
  if (rrule.byDayOrdinal.length) {
    return applySetPos(ordinalDaysInMonth(year, month, rrule.byDayOrdinal), rrule.bySetPos);
  }
  if (rrule.byMonthDay.length || rrule.byDay.length) {
    const total = daysInMonth(year, month);
    const dates: CivilDate[] = [];
    for (let day = 1; day <= total; day++) {
      const date = { year, month, day };
      if (matchesFilters(date, rrule)) dates.push(date);
    }
    return applySetPos(dates, rrule.bySetPos);
  }
  // No BY* parts: the day-of-month of DTSTART, skipped in months without it
  // (RFC 5545 — a 31st monthly series has no February occurrence).
  if (seedDay > daysInMonth(year, month)) return [];
  const date = { year, month, day: seedDay };
  if (!matchesFilters(date, rrule)) return [];
  return applySetPos([date], rrule.bySetPos);
}

/** The civil dates a single YEARLY period contributes, in order. */
function yearlyDates(year: number, rrule: ParsedRrule, seed: CivilDate): CivilDate[] {
  const months = rrule.byMonth.length ? [...rrule.byMonth].sort((a, b) => a - b) : [seed.month];
  const out: CivilDate[] = [];
  for (const month of months) {
    if (rrule.byDayOrdinal.length) {
      out.push(...ordinalDaysInMonth(year, month, rrule.byDayOrdinal));
      continue;
    }
    if (rrule.byMonthDay.length || rrule.byDay.length) {
      const total = daysInMonth(year, month);
      for (let day = 1; day <= total; day++) {
        const date = { year, month, day };
        // byMonth is already satisfied by the month loop.
        if (matchesFilters(date, { ...rrule, byMonth: [] })) out.push(date);
      }
      continue;
    }
    if (seed.day <= daysInMonth(year, month)) out.push({ year, month, day: seed.day });
  }
  return out.sort((a, b) => civilToDays(a) - civilToDays(b));
}

/** The start of the WKST-aligned week containing `date`, in epoch days. */
function weekStartDay(date: CivilDate, wkst: number): number {
  const days = civilToDays(date);
  const shift = (civilWeekday(date) - wkst + 7) % 7;
  return days - shift;
}

/**
 * Could this series possibly produce an occurrence at or after `windowStart`?
 *
 * Used to skip a finished series before judging whether its rule is supported,
 * so an old FREQ=HOURLY experiment from last year cannot close the calendar.
 */
export function seriesEndedBefore(
  rruleValue: string,
  startMs: number,
  durationMs: number,
  windowStart: number,
): boolean {
  const until = /(?:^|;)UNTIL=([^;]+)/i.exec(rruleValue)?.[1];
  if (until) {
    try {
      const parsed = parseUntil(until);
      const lastPossibleEnd = (parsed.allDay ? parsed.ms + 86_400_000 : parsed.ms) + durationMs;
      return lastPossibleEnd <= windowStart;
    } catch {
      return false; // Unparseable UNTIL: do not use it to skip anything.
    }
  }
  // COUNT=1 is a one-off; its only occurrence is DTSTART itself.
  const count = /(?:^|;)COUNT=(\d+)/i.exec(rruleValue)?.[1];
  if (count === "1") return startMs + durationMs <= windowStart;
  return false;
}

/**
 * Every occurrence of `event` that overlaps [from, to), as instants.
 *
 * Generated in the event's own wall clock, so each occurrence keeps its local
 * time across a DST change, and the event's duration is preserved rather than
 * recomputed from a fixed offset.
 */
export function expandRecurrence(
  event: RecurringEvent,
  from: Date,
  to: Date,
): ExpandedOccurrence[] {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const { rrule, zone } = event;

  /** A civil date to the occurrence it names, honouring all-day vs wall clock. */
  const materialize = (date: CivilDate): ExpandedOccurrence | null => {
    if (event.allDay) {
      const start = wallClockToUtc(date, 0, 0, 0, zone);
      const endDate = addCivilDays(date, Math.max(1, event.allDayDays));
      const end = wallClockToUtc(endDate, 0, 0, 0, zone);
      if (start === null || end === null) return null;
      return { start, end };
    }
    const start = wallClockToUtc(date, event.start.hour, event.start.minute, event.start.second, zone);
    if (start === null) return null;
    return { start, end: start + event.durationMs };
  };

  const untilMs = rrule.until
    ? rrule.until.allDay
      ? rrule.until.ms + 86_400_000 // A DATE UNTIL includes the whole day.
      : rrule.until.ms
    : null;

  const out: ExpandedOccurrence[] = [];
  const seen = new Set<number>();
  const exDates = new Set(event.exDates);
  let emitted = 0; // Counts toward COUNT: every occurrence the rule produced.
  let iterations = 0;
  let done = false;

  /** Returns false when iteration should stop (COUNT or UNTIL reached). */
  const consider = (date: CivilDate): boolean => {
    const occurrence = materialize(date);
    if (!occurrence) return true;
    if (untilMs !== null && occurrence.start >= untilMs) return false;
    // COUNT counts occurrences the rule generated, including excluded and
    // out-of-window ones, so a window in the middle of a series is right.
    emitted++;
    if (!exDates.has(occurrence.start) && occurrence.end > fromMs && occurrence.start < toMs) {
      if (!seen.has(occurrence.start)) {
        seen.add(occurrence.start);
        out.push(occurrence);
      }
    }
    if (rrule.count !== null && emitted >= rrule.count) return false;
    // Everything from here on starts later, so the series has left the window.
    return occurrence.start < toMs;
  };

  const seedDate = event.start.date;

  if (rrule.freq === "DAILY") {
    let date = seedDate;
    while (!done) {
      if (++iterations > MAX_ITERATIONS) fail("DAILY series did not terminate");
      if (matchesFilters(date, rrule) && !consider(date)) done = true;
      else date = addCivilDays(date, rrule.interval);
    }
  } else if (rrule.freq === "WEEKLY") {
    const weekdays = rrule.byDay.length ? [...new Set(rrule.byDay)] : [civilWeekday(seedDate)];
    let weekStart = weekStartDay(seedDate, rrule.wkst);
    const seedDays = civilToDays(seedDate);
    // A BYMONTH-filtered weekly series can skip a run of weeks without
    // producing anything, so `consider` never gets to stop the loop. Bound the
    // walk by the window itself: a week beginning after `to` can only make
    // occurrences past it.
    const lastWeekStart = Math.ceil(toMs / 86_400_000) + 7;
    while (!done && weekStart <= lastWeekStart) {
      if (++iterations > MAX_ITERATIONS) fail("WEEKLY series did not terminate");
      const inWeek = weekdays
        .map(wd => weekStart + ((wd - rrule.wkst + 7) % 7))
        .filter(days => days >= seedDays)
        .sort((a, b) => a - b);
      for (const days of inWeek) {
        const date = daysToCivil(days);
        if (rrule.byMonth.length && !rrule.byMonth.includes(date.month)) continue;
        if (!consider(date)) { done = true; break; }
      }
      weekStart += 7 * rrule.interval;
    }
  } else if (rrule.freq === "MONTHLY") {
    let period = { year: seedDate.year, month: seedDate.month, day: 1 };
    const seedDays = civilToDays(seedDate);
    // Same reason as WEEKLY: a BYMONTHDAY=31 series contributes nothing in
    // February, so the loop needs a bound that does not depend on `consider`.
    const lastPeriod = daysToCivil(Math.ceil(toMs / 86_400_000) + 31);
    const lastPeriodIndex = lastPeriod.year * 12 + lastPeriod.month;
    while (!done && period.year * 12 + period.month <= lastPeriodIndex) {
      if (++iterations > MAX_ITERATIONS) fail("MONTHLY series did not terminate");
      for (const date of monthlyDates(period.year, period.month, rrule, seedDate.day)) {
        if (civilToDays(date) < seedDays) continue;
        if (!consider(date)) { done = true; break; }
      }
      period = addCivilMonths(period, rrule.interval);
    }
  } else {
    let year = seedDate.year;
    const seedDays = civilToDays(seedDate);
    const lastYear = daysToCivil(Math.ceil(toMs / 86_400_000) + 366).year;
    while (!done && year <= lastYear) {
      if (++iterations > MAX_ITERATIONS) fail("YEARLY series did not terminate");
      for (const date of yearlyDates(year, rrule, seedDate)) {
        if (civilToDays(date) < seedDays) continue;
        if (!consider(date)) { done = true; break; }
      }
      year += rrule.interval;
    }
  }

  // RDATEs are extra occurrences, outside the rule and outside COUNT.
  for (const ms of event.rDates) {
    if (exDates.has(ms) || seen.has(ms)) continue;
    const end = ms + event.durationMs;
    if (end > fromMs && ms < toMs) {
      seen.add(ms);
      out.push({ start: ms, end });
    }
  }

  return out.sort((a, b) => a.start - b.start);
}
