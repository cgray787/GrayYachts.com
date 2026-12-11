/**
 * Calendar arithmetic shared by the iCalendar reader (`caldav.ts`) and the
 * local recurrence expander (`recurrence.ts`).
 *
 * Two different notions of time live here and must not be confused:
 *
 *  - a **civil date** is a bare year/month/day with no zone, the thing an
 *    RRULE actually iterates over ("the 3rd Monday of every month"). Civil
 *    arithmetic is done through `Date.UTC`, which is just a convenient
 *    proleptic Gregorian calculator — the UTC part is incidental;
 *  - an **instant** is a real point in time, which is what busy intervals are
 *    made of. Turning a civil date plus a wall clock into an instant needs a
 *    zone, and that is `wallClockToUtc`.
 *
 * Keeping the two apart is what makes a recurring series stay DST-correct: a
 * 10 AM weekly call is 10 AM in every occurrence, which is 17:00Z in summer
 * and 18:00Z in winter.
 */

export type CivilDate = { year: number; month: number; day: number };

const MS_PER_DAY = 86_400_000;

/**
 * A wall clock in a named zone as the instant it names, or null if the runtime
 * does not know the zone.
 *
 * Guess with the wall clock read as UTC, read the guess back in the zone, and
 * correct by the error. Two passes converge even across a DST boundary, the
 * same technique `pacificWallClockToUtc` uses in slots.ts.
 *
 * A wall clock that does not exist (the hour skipped by the spring-forward) or
 * happens twice (the hour repeated by the fall-back) resolves to one of the
 * neighbouring instants rather than failing. For a busy lookup that is the
 * right trade: the block lands within an hour of the truth instead of
 * vanishing.
 */
export function wallClockToUtc(
  date: CivilDate,
  hour: number,
  minute: number,
  second: number,
  zone: string,
): number | null {
  const wanted = Date.UTC(date.year, date.month - 1, date.day, hour, minute, second);
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
  } catch {
    return null;
  }
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const p: Record<string, string> = {};
    for (const part of fmt.formatToParts(new Date(guess))) p[part.type] = part.value;
    const actual = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    const drift = wanted - actual;
    if (drift === 0) break;
    guess += drift;
  }
  return guess;
}

/** Days since the epoch for a civil date; the unit civil arithmetic counts in. */
export function civilToDays(date: CivilDate): number {
  return Date.UTC(date.year, date.month - 1, date.day) / MS_PER_DAY;
}

export function daysToCivil(days: number): CivilDate {
  const d = new Date(days * MS_PER_DAY);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function addCivilDays(date: CivilDate, n: number): CivilDate {
  return daysToCivil(civilToDays(date) + n);
}

/** 0 = Sunday, matching Date#getUTCDay and the BYDAY table below. */
export function civilWeekday(date: CivilDate): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Add whole months, clamping a day that the target month does not have. */
export function addCivilMonths(date: CivilDate, n: number): CivilDate {
  const total = (date.year * 12 + (date.month - 1)) + n;
  const year = Math.floor(total / 12);
  const month = (total % 12 + 12) % 12 + 1;
  return { year, month, day: Math.min(date.day, daysInMonth(year, month)) };
}

/** "YYYYMMDD" for a civil date, the form an iCalendar DATE value uses. */
export function civilToIcsDate(date: CivilDate): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.year}${pad(date.month)}${pad(date.day)}`;
}

/** "YYYY-MM-DD", the form slots.ts speaks. */
export function civilToIsoDate(date: CivilDate): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.year}-${pad(date.month)}-${pad(date.day)}`;
}

/** BYDAY weekday codes, in `Date#getUTCDay` order. */
export const WEEKDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
