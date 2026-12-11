/**
 * Slot arithmetic for /book — pure, no Next or Cloudflare imports so the rules
 * can be unit tested directly.
 *
 * Everything the visitor sees is Pacific wall-clock time; everything we store
 * or compare is a UTC instant. The conversion is done with Intl rather than a
 * date library so it stays DST-correct (9 AM Pacific is 16:00Z under PDT and
 * 17:00Z under PST) without adding a dependency.
 */

export const SLOT_MINUTES = 30;
/**
 * Travel/overrun padding around anything already on the calendar. A slot is
 * withheld if it overlaps a busy block grown by this much at each end, so a
 * call never starts the minute an appointment ends. Matches the engine's
 * 15 minute buffer, which is what keeps /book from offering the slot right
 * after an engine-booked call. Applies to calendar events only — the notice
 * and business-hours rules are unaffected.
 */
export const BUFFER_MINUTES = 15;
/** A call must start at least this far from now. */
export const NOTICE_MINUTES = 120;
/** How far ahead the calendar opens. */
export const MAX_DAYS_AHEAD = 60;
export const TZ = "America/Los_Angeles";

/** First slot start, in minutes from Pacific midnight (9:00 AM). */
export const OPEN_MINUTES = 9 * 60;
/** Monday–Friday close (5:00 PM), so the last start is 4:30 PM. */
export const WEEKDAY_CLOSE_MINUTES = 17 * 60;
/** Saturday close (12:00 PM), so the last start is 11:30 AM. */
export const SATURDAY_CLOSE_MINUTES = 12 * 60;

/** A busy block from the calendar, as UTC instants. */
export type BusyInterval = { start: string; end: string };

export type OpenSlot = {
  /** Slot start as an ISO 8601 UTC string. */
  start: string;
  /** Pacific calendar date, "YYYY-MM-DD". */
  date: string;
  /** Pacific wall-clock start, "HH:MM" 24-hour. */
  time: string;
  /** Human label in Pacific, e.g. "9:30 AM". */
  label: string;
};

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

const partsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

type PacificParts = { year: number; month: number; day: number; hour: number; minute: number };

/** Break a UTC instant into Pacific wall-clock parts. */
function pacificParts(instant: Date): PacificParts {
  const out: Record<string, string> = {};
  for (const part of partsFormatter.formatToParts(instant)) out[part.type] = part.value;
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    hour: Number(out.hour),
    minute: Number(out.minute),
  };
}

/** The Pacific calendar date of a UTC instant, "YYYY-MM-DD". */
export function pacificDateOf(instant: Date): string {
  const p = pacificParts(instant);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Minutes from Pacific midnight for a UTC instant. */
export function pacificMinutesOf(instant: Date): number {
  const p = pacificParts(instant);
  return p.hour * 60 + p.minute;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Turn a Pacific wall-clock date + minute-of-day into the UTC instant it names.
 *
 * Pacific is UTC-7 or UTC-8 depending on DST, and which one applies depends on
 * the instant we are trying to find. We guess with a fixed offset, read back
 * what that guess actually is in Pacific, and correct by the error. Two passes
 * converge even across a DST boundary.
 */
export function pacificWallClockToUtc(date: string, minutes: number): Date {
  const [year, month, day] = date.split("-").map(Number);
  const wanted = Date.UTC(year, month - 1, day, 0, 0) + minutes * MS_PER_MINUTE;
  let guess = wanted + 8 * 60 * MS_PER_MINUTE; // assume PST first
  for (let i = 0; i < 2; i++) {
    const p = pacificParts(new Date(guess));
    const actual = Date.UTC(p.year, p.month - 1, p.day, 0, 0) + (p.hour * 60 + p.minute) * MS_PER_MINUTE;
    const drift = wanted - actual;
    if (drift === 0) break;
    guess += drift;
  }
  return new Date(guess);
}

/** Day of week (0 = Sunday) for a Pacific "YYYY-MM-DD" date, calendar-only. */
export function dayOfWeek(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Close time in minutes for a Pacific date, or null when closed all day. */
export function closeMinutesFor(date: string): number | null {
  const dow = dayOfWeek(date);
  if (dow === 0) return null; // Closed Sundays.
  if (dow === 6) return SATURDAY_CLOSE_MINUTES;
  return WEEKDAY_CLOSE_MINUTES;
}

/** Add whole days to a Pacific "YYYY-MM-DD" date. */
export function addDays(date: string, n: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const t = new Date(Date.UTC(year, month - 1, day) + n * MS_PER_DAY);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Whole days from `from` to `to`, both Pacific "YYYY-MM-DD". */
export function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / MS_PER_DAY);
}

/** 9 * 60 + 30 -> "9:30 AM", in Pacific terms. */
export function minutesToLabel(minutes: number): string {
  const h24 = Math.floor(minutes / 60);
  const mm = minutes % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 || 12;
  return `${h12}:${pad(mm)} ${suffix}`;
}

/** [aStart,aEnd) overlaps [bStart,bEnd)? Touching edges do not overlap. */
function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

type ParsedBusy = { start: number; end: number };

/**
 * Busy blocks as instants, each grown by BUFFER_MINUTES at both ends.
 * Malformed and zero-length blocks are dropped rather than buffered: a block
 * that is not a real interval should not close any time.
 */
function parseBusy(busy: BusyInterval[] | undefined): ParsedBusy[] {
  if (!busy?.length) return [];
  const buffer = BUFFER_MINUTES * MS_PER_MINUTE;
  const out: ParsedBusy[] = [];
  for (const b of busy) {
    const start = Date.parse(b.start);
    const end = Date.parse(b.end);
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) continue;
    out.push({ start: start - buffer, end: end + buffer });
  }
  return out;
}

export type GenerateOpenSlotsInput = {
  /** First Pacific date to consider, "YYYY-MM-DD". */
  fromDate: string;
  /** Last Pacific date to consider, inclusive, "YYYY-MM-DD". */
  toDate: string;
  /** "Now" as a UTC instant; slots are measured against it. */
  now: Date;
  /**
   * Busy blocks as UTC instants. A slot is withheld if it overlaps any of them
   * widened by BUFFER_MINUTES at each end.
   */
  busy?: BusyInterval[];
};

/**
 * Every bookable slot in the range: inside business hours, at least
 * NOTICE_MINUTES away, within MAX_DAYS_AHEAD, and clear of every busy block
 * plus its BUFFER_MINUTES padding. Busy slots are simply absent — the API
 * never tells a visitor why.
 */
export function generateOpenSlots({ fromDate, toDate, now, busy }: GenerateOpenSlotsInput): OpenSlot[] {
  const blocks = parseBusy(busy);
  const earliest = now.getTime() + NOTICE_MINUTES * MS_PER_MINUTE;
  const today = pacificDateOf(now);
  const lastAllowed = addDays(today, MAX_DAYS_AHEAD);

  let cursor = daysBetween(fromDate, today) > 0 ? today : fromDate;
  const end = daysBetween(toDate, lastAllowed) < 0 ? lastAllowed : toDate;

  const slots: OpenSlot[] = [];
  // Guard the loop with a day count as well as the date compare so a reversed
  // or absurd range can never spin.
  for (let guard = 0; guard <= MAX_DAYS_AHEAD + 1 && daysBetween(cursor, end) >= 0; guard++) {
    const close = closeMinutesFor(cursor);
    if (close !== null) {
      for (let m = OPEN_MINUTES; m + SLOT_MINUTES <= close; m += SLOT_MINUTES) {
        const start = pacificWallClockToUtc(cursor, m);
        const startMs = start.getTime();
        if (startMs < earliest) continue;
        const endMs = startMs + SLOT_MINUTES * MS_PER_MINUTE;
        if (blocks.some(b => overlaps(startMs, endMs, b.start, b.end))) continue;
        slots.push({
          start: start.toISOString(),
          date: cursor,
          time: `${pad(Math.floor(m / 60))}:${pad(m % 60)}`,
          label: minutesToLabel(m),
        });
      }
    }
    cursor = addDays(cursor, 1);
  }
  return slots;
}

/**
 * Is this exact start still bookable? Used by POST /api/booking after
 * re-reading the calendar, so a slot taken since the page loaded is rejected.
 */
export function isSlotBookable(startISO: string, now: Date, busy: BusyInterval[] = []): boolean {
  const startMs = Date.parse(startISO);
  if (Number.isNaN(startMs)) return false;

  const start = new Date(startMs);
  const date = pacificDateOf(start);
  const minutes = pacificMinutesOf(start);

  // Must land on a real slot boundary inside business hours.
  if (minutes % SLOT_MINUTES !== 0) return false;
  const close = closeMinutesFor(date);
  if (close === null) return false;
  if (minutes < OPEN_MINUTES || minutes + SLOT_MINUTES > close) return false;

  // Re-deriving the instant from the wall clock catches a start that is on a
  // boundary in Pacific terms but is not the instant it claims to be.
  if (pacificWallClockToUtc(date, minutes).getTime() !== startMs) return false;

  if (startMs < now.getTime() + NOTICE_MINUTES * MS_PER_MINUTE) return false;
  if (daysBetween(pacificDateOf(now), date) > MAX_DAYS_AHEAD) return false;

  const endMs = startMs + SLOT_MINUTES * MS_PER_MINUTE;
  return !parseBusy(busy).some(b => overlaps(startMs, endMs, b.start, b.end));
}
