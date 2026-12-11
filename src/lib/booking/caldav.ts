/**
 * Minimal iCloud CalDAV client for /book: read free/busy, write one event.
 *
 * Plain `fetch` + regex on purpose. The Worker runtime has no XML parser and
 * cannot run most CalDAV libraries, and the surface we need is small: three
 * PROPFINDs to discover the calendar home, one REPORT per calendar for busy
 * times, one PUT to create an event.
 *
 * Credentials are an iCloud app-specific password read from the environment.
 * They are never interpolated into an error message, a log line or a thrown
 * value — only into the Authorization header.
 */

import {
  SLOT_MINUTES,
  TZ as PACIFIC_TZ,
  addDays,
  pacificWallClockToUtc,
  type BusyInterval,
} from "./slots";
import { CalDavConfigError, CalDavError } from "./caldav-error";
import {
  expandRecurrence,
  parseRrule,
  seriesEndedBefore,
  type RecurringEvent,
} from "./recurrence";
import { wallClockToUtc, type CivilDate } from "./ical-time";

// The error classes live in their own module so recurrence.ts can throw a
// CalDavError without a circular import; re-exported because caldav.ts is the
// entry point every caller already imports from.
export { CalDavConfigError, CalDavError };

/** The injectable fetch; tests pass a stub, the Worker passes the global. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type CalDavCredentials = {
  username: string;
  password: string;
  /**
   * ICLOUD_CALENDAR_NAME: a calendar display name (e.g. "Work"), matched
   * case-insensitively, or the full URL of one of the discovered calendars.
   */
  bookingCalendar: string;
};

export type CalendarInfo = { url: string; displayName: string };

export type DiscoveryResult = { calendarHome: string; calendars: CalendarInfo[] };

export type CreatedEvent = { uid: string; url: string; calendarUrl: string };

export type BookingEventInput = {
  uid: string;
  start: Date;
  name: string;
  phone: string;
  email: string;
  boat: string;
  location: string;
  intent: "selling" | "buying";
  /** DTSTAMP; injectable so tests are deterministic. */
  now?: Date;
};

const ROOT = "https://caldav.icloud.com/";
const DISCOVERY_TTL_MS = 10 * 60 * 1000;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

/** Just the variables this module reads, so tests can pass a bare object. */
export type CalDavEnv = Record<string, string | undefined>;

/** Read credentials from the Worker environment, or explain what is missing. */
export function readCredentials(env: CalDavEnv = process.env): CalDavCredentials {
  const username = env.ICLOUD_CALDAV_USER?.trim();
  const password = env.ICLOUD_CALDAV_APP_PASSWORD?.trim();
  const bookingCalendar = env.ICLOUD_CALENDAR_NAME?.trim();
  const missing: string[] = [];
  if (!username) missing.push("ICLOUD_CALDAV_USER");
  if (!password) missing.push("ICLOUD_CALDAV_APP_PASSWORD");
  if (!bookingCalendar) missing.push("ICLOUD_CALENDAR_NAME");
  if (missing.length) throw new CalDavConfigError(`Missing booking configuration: ${missing.join(", ")}`);
  return { username: username!, password: password!, bookingCalendar: bookingCalendar! };
}

/** True when every CalDAV variable is present, without throwing. */
export function bookingConfigured(env: CalDavEnv = process.env): boolean {
  return Boolean(
    env.ICLOUD_CALDAV_USER?.trim() && env.ICLOUD_CALDAV_APP_PASSWORD?.trim() && env.ICLOUD_CALENDAR_NAME?.trim(),
  );
}

function authHeader(creds: CalDavCredentials): string {
  return `Basic ${btoa(`${creds.username}:${creds.password}`)}`;
}

async function dav(
  fetchImpl: FetchLike,
  url: string,
  init: { method: string; body?: string; headers?: Record<string, string> },
  creds: CalDavCredentials,
): Promise<{ res: Response; text: string }> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: init.method,
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: authHeader(creds),
        "Content-Type": "application/xml; charset=utf-8",
        ...init.headers,
      },
      body: init.body,
    });
  } catch {
    // Deliberately not including the caught value: it can echo the request.
    throw new CalDavError(`Calendar request failed: ${init.method} could not reach the calendar server`);
  }
  const text = await res.text().catch(() => "");
  return { res, text };
}

/** Resolve an href from a multistatus against the URL that returned it. */
function resolveHref(href: string, base: string): string {
  return new URL(href.trim(), base).toString();
}

function tagContents(xml: string, localName: string): string[] {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${localName}>`, "gi");
  const out: string[] = [];
  for (const m of xml.matchAll(re)) out.push(m[1]);
  return out;
}

function firstHref(xml: string): string | null {
  const m = xml.match(/<(?:[a-zA-Z0-9_-]+:)?href(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?href>/i);
  return m ? m[1].trim() : null;
}

/** Split a multistatus body into its <response> elements. */
function responses(xml: string): string[] {
  return tagContents(xml, "response");
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

let discoveryCache: { at: number; key: string; value: DiscoveryResult } | null = null;

/** Exposed for tests; the 10 minute TTL otherwise leaks state between cases. */
export function clearDiscoveryCache(): void {
  discoveryCache = null;
}

/**
 * current-user-principal -> calendar-home-set -> the VEVENT calendars under it.
 * iCloud answers the first PROPFIND from caldav.icloud.com but puts the real
 * home on a sharded host (pNN-caldav.icloud.com), so every href is resolved
 * against the response URL rather than assumed to be on the same host.
 */
export async function discover(
  creds: CalDavCredentials,
  fetchImpl: FetchLike,
  options: { force?: boolean; now?: number } = {},
): Promise<DiscoveryResult> {
  const nowMs = options.now ?? Date.now();
  const key = `${creds.username}|${creds.bookingCalendar}`;
  if (!options.force && discoveryCache && discoveryCache.key === key && nowMs - discoveryCache.at < DISCOVERY_TTL_MS) {
    return discoveryCache.value;
  }

  const principalBody =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>';
  const principalRes = await dav(
    fetchImpl,
    ROOT,
    { method: "PROPFIND", body: principalBody, headers: { Depth: "0" } },
    creds,
  );
  if (principalRes.res.status !== 207 && !principalRes.res.ok) {
    throw new CalDavError("Calendar discovery failed at the principal step", principalRes.res.status);
  }
  const principalBlock = tagContents(principalRes.text, "current-user-principal").join("");
  const principalHref = firstHref(principalBlock) ?? firstHref(principalRes.text);
  if (!principalHref) throw new CalDavError("Calendar discovery returned no principal");
  const principalUrl = resolveHref(principalHref, principalRes.res.url || ROOT);

  const homeBody =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
    "<d:prop><c:calendar-home-set/></d:prop></d:propfind>";
  const homeRes = await dav(
    fetchImpl,
    principalUrl,
    { method: "PROPFIND", body: homeBody, headers: { Depth: "0" } },
    creds,
  );
  if (homeRes.res.status !== 207 && !homeRes.res.ok) {
    throw new CalDavError("Calendar discovery failed at the home-set step", homeRes.res.status);
  }
  const homeBlock = tagContents(homeRes.text, "calendar-home-set").join("");
  const homeHref = firstHref(homeBlock);
  if (!homeHref) throw new CalDavError("Calendar discovery returned no calendar home");
  const calendarHome = resolveHref(homeHref, homeRes.res.url || principalUrl);

  const listBody =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
    "<d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/></d:prop></d:propfind>";
  const listRes = await dav(
    fetchImpl,
    calendarHome,
    { method: "PROPFIND", body: listBody, headers: { Depth: "1" } },
    creds,
  );
  if (listRes.res.status !== 207 && !listRes.res.ok) {
    throw new CalDavError("Calendar listing failed", listRes.res.status);
  }

  const calendars: CalendarInfo[] = [];
  for (const block of responses(listRes.text)) {
    const href = firstHref(block);
    if (!href) continue;
    const isCalendar = /<(?:[a-zA-Z0-9_-]+:)?calendar(?:\s[^>]*)?\/>/i.test(block);
    if (!isCalendar) continue;
    const components = tagContents(block, "supported-calendar-component-set").join("");
    // A calendar with no component set advertised still accepts events; only
    // skip when it advertises components and VEVENT is not among them.
    // iCloud quotes this attribute with single quotes
    // (<comp name='VEVENT'/>), not just the double quotes RFC 4791's own
    // examples use, so both must match or every real calendar gets skipped.
    if (components && !/name\s*=\s*["']VEVENT["']/i.test(components)) continue;
    const url = resolveHref(href, listRes.res.url || calendarHome);
    if (url.replace(/\/$/, "") === calendarHome.replace(/\/$/, "")) continue;
    const displayName = decodeXml(tagContents(block, "displayname")[0] ?? "").trim();
    calendars.push({ url, displayName });
  }

  const value: DiscoveryResult = { calendarHome, calendars };
  discoveryCache = { at: nowMs, key, value };
  return value;
}

/**
 * The calendar named by ICLOUD_CALENDAR_NAME — normally a display name like
 * "Work", matched case-insensitively.
 *
 * A full URL is accepted only when it is one of the calendars discovery just
 * returned. An arbitrary `https://` URL is rejected: otherwise a mistyped or
 * tampered value would make the route PUT a lead's details to a host outside
 * the account's own calendar home.
 */
export function resolveBookingCalendar(
  calendars: CalendarInfo[],
  bookingCalendar: string,
): CalendarInfo | null {
  const wanted = bookingCalendar.trim();
  if (/^https?:\/\//i.test(wanted)) {
    const norm = (u: string) => u.replace(/\/$/, "").toLowerCase();
    return calendars.find(c => norm(c.url) === norm(wanted)) ?? null;
  }
  const lower = wanted.toLowerCase();
  return calendars.find(c => c.displayName.toLowerCase() === lower) ?? null;
}

/* ------------------------------ iCalendar parsing ------------------------------ */

/** Undo RFC 5545 line folding: a CRLF followed by a space or tab continues the line. */
export function unfoldIcs(text: string): string[] {
  const raw = text.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];
  for (const line of raw) {
    if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += line.slice(1);
    else lines.push(line);
  }
  return lines;
}

/**
 * An iCalendar date or date-time, resolved to an instant and tagged with the
 * wall clock it named, which the recurrence expander needs to generate later
 * occurrences in the same local time.
 */
type IcsMoment = {
  ms: number;
  allDay: boolean;
  /** Civil date parts as written in the value. */
  date: CivilDate;
  hour: number;
  minute: number;
  second: number;
  /**
   * The zone the wall clock belongs to: the TZID when it was usable, `"UTC"`
   * for a `Z` value, Pacific for a floating or unknown-TZID one, and null for
   * an all-day value, which has no wall clock at all.
   */
  zone: string | null;
};

/**
 * The zone a floating or unknown-TZID value is read in.
 *
 * RFC 5545 says a floating time is whatever local time the reader is in; the
 * reader of this calendar is Connor, so it is Pacific. Reading it as UTC put
 * every floating event eight hours early — a floating 10:00 AM call was
 * recorded as 2:00 AM and blocked nothing. An unknown or malformed TZID falls
 * back to the same zone for the same reason: it keeps the block near where the
 * event really is, whereas dropping it would open a slot that is busy.
 */
function parseIcsDate(value: string, params: Record<string, string>): IcsMoment | null {
  const v = value.trim();
  if ((params.VALUE ?? "").toUpperCase() === "DATE" || /^\d{8}$/.test(v)) {
    const m = v.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!m) return null;
    const date = { year: +m[1], month: +m[2], day: +m[3] };
    // An all-day value names a calendar day, not an instant. The interval it
    // covers is worked out by allDayInterval; `ms` keeps the midnight-UTC
    // encoding of the date itself so callers can still compare and sort.
    return { ms: Date.UTC(date.year, date.month - 1, date.day), allDay: true, date, hour: 0, minute: 0, second: 0, zone: null };
  }
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  const date = { year: +y, month: +mo, day: +d };
  const clock = { hour: +h, minute: +mi, second: +s };
  if (z) {
    // A UTC DTSTART recurs at the same UTC time (RFC 5545 3.8.5.3), so its own
    // wall clock is UTC. Its local time therefore shifts by an hour across a
    // DST change — that is the spec's answer, not a bug, and it is the one
    // reading that does not invent a zone the event never named.
    return { ms: Date.UTC(date.year, date.month - 1, date.day, +h, +mi, +s), allDay: false, date, ...clock, zone: "UTC" };
  }

  const tzid = params.TZID?.trim();
  const inZone = tzid ? wallClockToUtc(date, +h, +mi, +s, tzid) : null;
  if (inZone !== null) {
    return { ms: inZone, allDay: false, date, ...clock, zone: tzid! };
  }
  const pacific = wallClockToUtc(date, +h, +mi, +s, PACIFIC_TZ);
  return {
    ms: pacific ?? Date.UTC(date.year, date.month - 1, date.day, +h, +mi, +s),
    allDay: false,
    date,
    ...clock,
    zone: PACIFIC_TZ,
  };
}

/** ISO 8601 duration as used by DURATION, e.g. PT1H30M, P1D. */
export function parseIcsDuration(value: string): number | null {
  const m = value.trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const [w, d, h, mi, s] = [m[2], m[3], m[4], m[5], m[6]].map(x => (x ? Number(x) : 0));
  const ms = ((w * 7 + d) * 86400 + h * 3600 + mi * 60 + s) * 1000;
  if (ms === 0) return null;
  return sign * ms;
}

function splitLine(line: string): { name: string; params: Record<string, string>; value: string } | null {
  const colon = line.indexOf(":");
  if (colon < 0) return null;
  const left = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const bits = left.split(";");
  const name = bits[0].toUpperCase();
  const params: Record<string, string> = {};
  for (const bit of bits.slice(1)) {
    const eq = bit.indexOf("=");
    if (eq < 0) continue;
    params[bit.slice(0, eq).toUpperCase()] = bit.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name, params, value };
}

/** The "YYYY-MM-DD" a DATE value encodes (parseIcsDate stores it at UTC midnight). */
function dateStringOf(ms: number): string {
  const d = new Date(ms);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/**
 * The instant interval an all-day event covers.
 *
 * An all-day event is a run of calendar days, so it holds Pacific midnight to
 * Pacific midnight — 23 or 25 hours on a DST-change day, which is why the
 * bounds go through `pacificWallClockToUtc` rather than adding 86,400,000 ms.
 * DTEND is exclusive (RFC 5545 3.6.1): DTSTART 20261026 / DTEND 20261027 is the
 * 26th only. With no DTEND and no DURATION the event is one day.
 */
function allDayInterval(
  startMs: number,
  end: IcsMoment | null,
  duration: number | null,
): { start: number; end: number } {
  const startDate = dateStringOf(startMs);
  const startInstant = pacificWallClockToUtc(startDate, 0).getTime();

  // A DATE-TIME DTEND on an all-day DTSTART is malformed but unambiguous.
  if (end && !end.allDay) return { start: startInstant, end: end.ms };

  let endDate: string;
  if (end) endDate = dateStringOf(end.ms);
  else if (duration !== null) endDate = addDays(startDate, Math.max(1, Math.round(duration / MS_PER_DAY)));
  else endDate = addDays(startDate, 1);

  const endInstant = pacificWallClockToUtc(endDate, 0).getTime();
  // A DTEND at or before DTSTART still covers the start day.
  if (endInstant <= startInstant) return { start: startInstant, end: pacificWallClockToUtc(addDays(startDate, 1), 0).getTime() };
  return { start: startInstant, end: endInstant };
}

/** Whole days an all-day event spans, DTEND exclusive, at least one. */
function allDayLength(startMs: number, end: IcsMoment | null, duration: number | null): number {
  if (end?.allDay) {
    const days = Math.round((end.ms - startMs) / MS_PER_DAY);
    return Math.max(1, days);
  }
  if (duration !== null) return Math.max(1, Math.round(duration / MS_PER_DAY));
  return 1;
}

/** One VEVENT's properties as collected while walking the document. */
type RawEvent = {
  start: IcsMoment | null;
  end: IcsMoment | null;
  duration: number | null;
  rrule: string | null;
  /** RECURRENCE-ID: this VEVENT replaces the instance at that original start. */
  recurrenceId: IcsMoment | null;
  exDates: number[];
  rDates: number[];
  cancelled: boolean;
  transparent: boolean;
  uid: string | null;
};

function emptyEvent(): RawEvent {
  return {
    start: null, end: null, duration: null, rrule: null, recurrenceId: null,
    exDates: [], rDates: [], cancelled: false, transparent: false, uid: null,
  };
}

/** The interval a single (non-recurring) VEVENT occupies, or null. */
function intervalOf(event: RawEvent): { start: number; end: number } | null {
  const { start, end, duration } = event;
  if (!start) return null;
  const span = start.allDay
    ? allDayInterval(start.ms, end, duration)
    : {
        start: start.ms,
        end: end && !end.allDay ? end.ms : duration !== null ? start.ms + duration : NaN,
      };
  if (!Number.isFinite(span.end) || span.end <= span.start) return null;
  return span;
}

/** Collect the VEVENTs of a document, keeping their order. */
function collectEvents(ics: string): RawEvent[] {
  const events: RawEvent[] = [];
  let current: RawEvent | null = null;
  let depth = 0; // VALARM and friends nest inside a VEVENT.

  for (const line of unfoldIcs(ics)) {
    const trimmed = line.trim();
    if (/^BEGIN:VEVENT$/i.test(trimmed)) {
      current = emptyEvent();
      depth = 0;
      continue;
    }
    if (/^END:VEVENT$/i.test(trimmed)) {
      if (current) events.push(current);
      current = null;
      continue;
    }
    if (!current) continue;
    // Skip the contents of a nested component (an alarm's own TRIGGER,
    // DURATION and so on are not the event's).
    if (/^BEGIN:/i.test(trimmed)) { depth++; continue; }
    if (/^END:/i.test(trimmed)) { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0) continue;

    const parsed = splitLine(trimmed);
    if (!parsed) continue;
    const { name, params, value } = parsed;
    switch (name) {
      case "DTSTART": current.start = parseIcsDate(value, params); break;
      case "DTEND": current.end = parseIcsDate(value, params); break;
      case "DURATION": current.duration = parseIcsDuration(value); break;
      case "RRULE": current.rrule = value.trim(); break;
      case "RECURRENCE-ID": current.recurrenceId = parseIcsDate(value, params); break;
      case "UID": current.uid = value.trim(); break;
      case "EXDATE":
      case "RDATE": {
        // Both are comma-separated lists and may repeat, with their own TZID
        // or VALUE=DATE. An all-day value is normalized to the instant the
        // generated occurrence would have, i.e. Pacific midnight of that day.
        const target = name === "EXDATE" ? current.exDates : current.rDates;
        for (const piece of value.split(",")) {
          const moment = parseIcsDate(piece, params);
          if (!moment) continue;
          target.push(moment.allDay ? pacificWallClockToUtc(dateStringOf(moment.ms), 0).getTime() : moment.ms);
        }
        break;
      }
      case "STATUS":
        if (value.trim().toUpperCase() === "CANCELLED") current.cancelled = true;
        break;
      case "TRANSP":
        if (value.trim().toUpperCase() === "TRANSPARENT") current.transparent = true;
        break;
    }
  }
  return events;
}

/** The window the expander generates occurrences for. */
export type ParseBusyOptions = {
  from: Date;
  to: Date;
};

/**
 * A very wide default window, used when a caller does not pass one.
 *
 * Only reached by tests and by callers that have no window in hand; `fetchBusy`
 * always passes the real one. It is bounded rather than infinite so a badly
 * behaved series still terminates.
 */
function defaultWindow(events: RawEvent[]): ParseBusyOptions {
  const starts = events.map(e => e.start?.ms).filter((n): n is number => typeof n === "number");
  const base = starts.length ? Math.min(...starts) : Date.now();
  return { from: new Date(base - 366 * MS_PER_DAY), to: new Date(base + 366 * MS_PER_DAY) };
}

/**
 * Busy intervals from an iCalendar document.
 *
 * All-day events (`VALUE=DATE`, or a bare 8-digit date) are busy for the whole
 * Pacific day or days they cover — a day Connor blocks out with an all-day
 * "Out of office" or a boat-show entry is not bookable. This matches
 * gy-sell-engine's reader, so both systems see the same busy days.
 *
 * Cancelled events and anything marked `TRANSP:TRANSPARENT` are skipped,
 * all-day or not: by definition they do not hold time.
 *
 * A VEVENT that still carries an `RRULE` — because the server ignored our
 * `<c:expand>`, or the event was synced from another client — is expanded
 * locally within `options`. A rule the expander does not understand throws
 * `CalDavError`, so the route fails closed rather than recording only the first
 * occurrence and leaving every later one bookable. VEVENTs with a
 * `RECURRENCE-ID` override the generated instance at that original start, and a
 * cancelled override removes it.
 */
export function parseBusyFromIcs(ics: string, options?: ParseBusyOptions): BusyInterval[] {
  const events = collectEvents(ics);
  const window = options ?? defaultWindow(events);
  const fromMs = window.from.getTime();
  const toMs = window.to.getTime();

  // Overrides are keyed by the original start they replace, so a series can be
  // expanded first and then patched.
  const overrides = new Map<string, Map<number, RawEvent>>();
  for (const event of events) {
    if (!event.recurrenceId) continue;
    const key = event.uid ?? "";
    const byStart = overrides.get(key) ?? new Map<number, RawEvent>();
    const originalStart = event.recurrenceId.allDay
      ? pacificWallClockToUtc(dateStringOf(event.recurrenceId.ms), 0).getTime()
      : event.recurrenceId.ms;
    byStart.set(originalStart, event);
    overrides.set(key, byStart);
  }

  const spans: { start: number; end: number }[] = [];

  for (const event of events) {
    if (event.cancelled || event.transparent) continue;
    if (!event.start) continue;

    // An override is applied through its series below, not on its own, so the
    // moved instance is not also counted at its original time.
    if (event.recurrenceId) continue;

    if (!event.rrule) {
      const span = intervalOf(event);
      if (span && span.end > fromMs && span.start < toMs) spans.push(span);
      continue;
    }

    const base = intervalOf(event);
    const durationMs = base ? base.end - base.start : 0;
    // A series that already finished cannot touch this window, so skip it
    // without judging its rule: an old FREQ=HOURLY experiment from last year
    // must not close the whole calendar.
    if (seriesEndedBefore(event.rrule, event.start.ms, durationMs, fromMs)) continue;

    const recurring: RecurringEvent = {
      start: {
        date: event.start.date,
        hour: event.start.hour,
        minute: event.start.minute,
        second: event.start.second,
      },
      durationMs,
      // An all-day DTSTART has no zone of its own, and its occurrences are
      // whole Pacific days (see allDayInterval), so Pacific is the right zone
      // for it. Everything else already carries the zone its wall clock is in.
      zone: event.start.zone ?? PACIFIC_TZ,
      allDay: event.start.allDay,
      allDayDays: allDayLength(event.start.ms, event.end, event.duration),
      rrule: parseRrule(event.rrule),
      exDates: event.exDates,
      rDates: event.rDates,
    };

    const byStart = overrides.get(event.uid ?? "");
    for (const occurrence of expandRecurrence(recurring, window.from, window.to)) {
      const override = byStart?.get(occurrence.start);
      if (override) {
        // A cancelled override deletes the instance; any other override
        // replaces it with its own DTSTART/DTEND, which may be outside the
        // original time entirely.
        if (override.cancelled || override.transparent) continue;
        const moved = intervalOf(override);
        if (moved && moved.end > fromMs && moved.start < toMs) spans.push(moved);
        continue;
      }
      if (occurrence.end > fromMs && occurrence.start < toMs) spans.push(occurrence);
    }
  }

  return spans.map(s => ({ start: new Date(s.start).toISOString(), end: new Date(s.end).toISOString() }));
}

/** Merge overlapping or touching intervals so the slot filter does less work. */
export function mergeBusy(intervals: BusyInterval[]): BusyInterval[] {
  const parsed = intervals
    .map(i => ({ s: Date.parse(i.start), e: Date.parse(i.end) }))
    .filter(i => !Number.isNaN(i.s) && !Number.isNaN(i.e) && i.e > i.s)
    .sort((a, b) => a.s - b.s);
  const out: { s: number; e: number }[] = [];
  for (const i of parsed) {
    const last = out[out.length - 1];
    if (last && i.s <= last.e) last.e = Math.max(last.e, i.e);
    else out.push({ ...i });
  }
  return out.map(i => ({ start: new Date(i.s).toISOString(), end: new Date(i.e).toISOString() }));
}

function icsStamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/* --------------------------------- reading --------------------------------- */

/**
 * Busy blocks across every VEVENT calendar in the window.
 *
 * Fails closed, never open. Zero discovered calendars used to return `[]`,
 * which is indistinguishable from "nothing is booked" — a discovery hiccup
 * would have opened every slot in the calendar for booking. A missing named
 * calendar is treated the same way: if the write target is not there, the read
 * is not trustworthy either, and finding that out at write time means the
 * visitor fills in the form before being turned away. Both throw, both routes
 * map that to a 502 and the phone fallback.
 *
 * `<c:expand>` asks the server to return recurring events as concrete
 * instances; `parseBusyFromIcs` expands anything that comes back with an RRULE
 * anyway, and throws rather than guess on a rule it does not support.
 */
export async function fetchBusy(
  from: Date,
  to: Date,
  creds: CalDavCredentials,
  fetchImpl: FetchLike,
): Promise<BusyInterval[]> {
  const { calendars } = await discover(creds, fetchImpl);
  if (!calendars.length) {
    throw new CalDavError("Calendar discovery returned no event calendars");
  }
  if (!resolveBookingCalendar(calendars, creds.bookingCalendar)) {
    throw new CalDavError("The configured booking calendar was not found");
  }
  const targets = calendars;

  const startStamp = icsStamp(from);
  const endStamp = icsStamp(to);
  const body =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
    "<d:prop><d:getetag/>" +
    `<c:calendar-data><c:expand start="${startStamp}" end="${endStamp}"/></c:calendar-data>` +
    "</d:prop>" +
    '<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">' +
    `<c:time-range start="${startStamp}" end="${endStamp}"/>` +
    "</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>";

  const all: BusyInterval[] = [];
  for (const cal of targets) {
    const { res, text } = await dav(
      fetchImpl,
      cal.url,
      { method: "REPORT", body, headers: { Depth: "1" } },
      creds,
    );
    if (res.status !== 207 && !res.ok) {
      throw new CalDavError("Calendar free/busy lookup failed", res.status);
    }
    for (const chunk of tagContents(text, "calendar-data")) {
      // The same window the REPORT asked for, so a locally expanded series
      // generates exactly the occurrences the server should have returned.
      all.push(...parseBusyFromIcs(decodeXml(chunk), { from, to }));
    }
  }
  return mergeBusy(all);
}

/* --------------------------------- writing --------------------------------- */

/**
 * RFC 5545 escaping for a TEXT value.
 *
 * U+2028, U+2029 and U+0085 are folded to a space first. iCloud splits
 * content lines only on CRLF, so they are not an injection vector there, but
 * they do end a line for other readers of the same ICS. validate.ts already
 * strips them from visitor input; doing it here as well means no caller can
 * get one into the iCalendar body by going round that.
 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/[\u0085\u2028\u2029]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\n|\r/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

/** Fold to 75 octets per line, continuations prefixed with one space. */
export function foldIcsLine(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let current = "";
  let currentBytes = 0;
  // Walk code points so a multi-byte character is never split mid-sequence.
  for (const ch of line) {
    const size = new TextEncoder().encode(ch).length;
    const limit = out.length === 0 ? 75 : 74; // continuations carry a leading space
    if (currentBytes + size > limit) {
      out.push(current);
      current = ch;
      currentBytes = size;
    } else {
      current += ch;
      currentBytes += size;
    }
  }
  if (current) out.push(current);
  return out.map((part, i) => (i === 0 ? part : ` ${part}`)).join("\r\n");
}

/** A complete VCALENDAR for one booked call, ready to PUT. */
export function buildEventIcs(input: BookingEventInput): string {
  const start = input.start;
  const end = new Date(start.getTime() + SLOT_MINUTES * MS_PER_MINUTE);
  const stamp = input.now ?? start;

  const summary = `Call ${input.name} (${input.boat}), ${input.intent}`;
  const description = [
    `Name: ${input.name}`,
    `Phone: ${input.phone}`,
    `Email: ${input.email}`,
    `Boat: ${input.boat}`,
    `Location: ${input.location}`,
    `Selling or buying: ${input.intent}`,
    "Booked via grayyachts.com/book",
  ].join("\n");

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Gray Yachts//Booking//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${input.uid}`,
    `DTSTAMP:${icsStamp(stamp)}`,
    `DTSTART:${icsStamp(start)}`,
    `DTEND:${icsStamp(end)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    "STATUS:CONFIRMED",
    "TRANSP:OPAQUE",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "DESCRIPTION:Call in 15 minutes",
    "TRIGGER:-PT15M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

/**
 * The UID for the event in a given slot — deterministic, one per slot start.
 *
 * It used to be a random UUID, which made `If-None-Match: *` useless: the
 * header only stops a second `PUT` to the *same* resource, so two requests for
 * one slot minted two UIDs, wrote two files and double-booked the half hour.
 * With the slot start in the UID, the second `PUT` targets the same resource
 * and iCloud answers 412, which the route turns into a 409.
 *
 * This is the backstop behind the Durable Object claim in ./claim.ts, not a
 * replacement for it: the claim also covers overlapping and adjacent bookings,
 * which share no UID.
 */
export function eventUidForSlot(slotStartMs: number): string {
  return `gy-book-${slotStartMs}@grayyachts.com`;
}

/**
 * Create the event. `If-None-Match: *` makes the PUT fail rather than
 * overwrite if that resource somehow already exists.
 */
export async function createEvent(
  input: BookingEventInput,
  creds: CalDavCredentials,
  fetchImpl: FetchLike,
): Promise<CreatedEvent> {
  const { calendars } = await discover(creds, fetchImpl);
  const calendar = resolveBookingCalendar(calendars, creds.bookingCalendar);
  if (!calendar) throw new CalDavError("The configured booking calendar was not found");

  const base = calendar.url.endsWith("/") ? calendar.url : `${calendar.url}/`;
  const url = `${base}${encodeURIComponent(input.uid)}.ics`;

  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "PUT",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: authHeader(creds),
        "Content-Type": "text/calendar; charset=utf-8",
        "If-None-Match": "*",
      },
      body: buildEventIcs(input),
    });
  } catch {
    throw new CalDavError("Could not write the booking to the calendar");
  }
  if (!res.ok) throw new CalDavError("Could not write the booking to the calendar", res.status);
  return { uid: input.uid, url, calendarUrl: calendar.url };
}
