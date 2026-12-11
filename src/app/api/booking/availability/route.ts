import { NextResponse } from "next/server";
import { clientIp, rateLimited, rateLimitResponse, AVAILABILITY_LIMIT } from "@/lib/rate-limit";
import {
  CalDavError,
  bookingConfigured,
  fetchBusy,
  readCredentials,
} from "@/lib/booking/caldav";
import {
  MAX_DAYS_AHEAD,
  SLOT_MINUTES,
  TZ,
  addDays,
  daysBetween,
  generateOpenSlots,
  pacificDateOf,
} from "@/lib/booking/slots";

export const dynamic = "force-dynamic";

/** Shown whenever the calendar cannot be read; the page falls back to the phone. */
const UNAVAILABLE = "Booking is temporarily unavailable, please call (425) 671-8474.";
/** A month view plus padding; anything wider is not a real page request. */
const MAX_RANGE_DAYS = 62;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const noStore = { "Cache-Control": "no-store" };

function badRequest(error: string) {
  return NextResponse.json({ ok: false, code: "bad_request", error }, { status: 400, headers: noStore });
}

/** A real calendar date, not just four-two-two digits. */
function validDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

export async function GET(req: Request) {
  const rl = await rateLimited(clientIp(req), AVAILABILITY_LIMIT);
  if (rl.limited) return rateLimitResponse(rl);

  const params = new URL(req.url).searchParams;
  const from = (params.get("from") ?? "").trim();
  const to = (params.get("to") ?? "").trim();

  if (!validDate(from) || !validDate(to)) {
    return badRequest("Provide from and to as YYYY-MM-DD dates.");
  }
  if (daysBetween(from, to) < 0) {
    return badRequest("The from date must not be after the to date.");
  }
  if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) {
    return badRequest(`Request at most ${MAX_RANGE_DAYS} days at a time.`);
  }

  if (!bookingConfigured()) {
    return NextResponse.json(
      { ok: false, code: "booking_unavailable", error: UNAVAILABLE },
      { status: 503, headers: noStore },
    );
  }

  const now = new Date();
  const today = pacificDateOf(now);
  const horizon = addDays(today, MAX_DAYS_AHEAD);
  // Clamp to the bookable window: a request for last month is not an error,
  // it just has no slots in it.
  const rangeFrom = daysBetween(from, today) > 0 ? today : from;
  const rangeTo = daysBetween(to, horizon) < 0 ? horizon : to;

  if (daysBetween(rangeFrom, rangeTo) < 0) {
    return NextResponse.json(
      { ok: true, timezone: TZ, slotMinutes: SLOT_MINUTES, slots: [] },
      { headers: noStore },
    );
  }

  try {
    const creds = readCredentials();
    // Pad the window by a day each side so an event starting the previous
    // evening in Pacific still blocks an early slot.
    const busyFrom = new Date(Date.parse(`${addDays(rangeFrom, -1)}T00:00:00Z`));
    const busyTo = new Date(Date.parse(`${addDays(rangeTo, 2)}T00:00:00Z`));
    const busy = await fetchBusy(busyFrom, busyTo, creds, fetch);
    const slots = generateOpenSlots({ fromDate: rangeFrom, toDate: rangeTo, now, busy });
    return NextResponse.json(
      { ok: true, timezone: TZ, slotMinutes: SLOT_MINUTES, slots },
      { headers: noStore },
    );
  } catch (e) {
    const status = e instanceof CalDavError ? e.status : undefined;
    console.error("[booking] availability lookup failed", status ?? "");
    return NextResponse.json(
      { ok: false, code: "booking_upstream", error: UNAVAILABLE },
      { status: 502, headers: noStore },
    );
  }
}
