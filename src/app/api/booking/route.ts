import { NextResponse } from "next/server";
import { clientIp, rateLimited, rateLimitResponse, BOOKING_LIMIT } from "@/lib/rate-limit";
import {
  CalDavError,
  bookingConfigured,
  createEvent,
  eventUidForSlot,
  fetchBusy,
  readCredentials,
} from "@/lib/booking/caldav";
import { claimSlot, releaseSlot } from "@/lib/booking/claim";
import { sendOwnerAlert, pacificWhen } from "@/lib/booking/notify";
import { insertBookedCall } from "@/lib/booking/store";
import { addDays, isSlotBookable, pacificDateOf } from "@/lib/booking/slots";
import { validateBooking } from "@/lib/booking/validate";

export const dynamic = "force-dynamic";

const UNAVAILABLE = "Booking is temporarily unavailable, please call (425) 671-8474.";
const TAKEN = "That time was just taken. Please choose another time.";

const noStore = { "Cache-Control": "no-store" };

/** The only origins /book is served from. */
const ALLOWED_ORIGINS = ["https://grayyachts.com", "https://www.grayyachts.com"];

type Body = Record<string, unknown> & {
  /** Honeypot — real visitors never fill this; bots do. */
  company?: string;
};

/**
 * `application/json`, with an optional charset parameter, case-insensitively.
 *
 * A cross-site HTML form can only send `text/plain`, `application/x-www-form-
 * urlencoded` or `multipart/form-data`. `req.json()` happily parsed a
 * JSON-shaped body sent as `text/plain`, which is exactly the shape a CSRF
 * form uses, so requiring JSON removes the simple-request path entirely.
 */
function isJsonContentType(req: Request): boolean {
  const raw = req.headers.get("content-type");
  if (!raw) return false;
  return raw.split(";")[0].trim().toLowerCase() === "application/json";
}

/** localhost and 127.0.0.1 on any port, http or https — never in production. */
function isLocalOrigin(origin: string): boolean {
  try {
    const { protocol, hostname } = new URL(origin);
    if (protocol !== "http:" && protocol !== "https:") return false;
    return hostname === "localhost" || hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

/**
 * The request's origin: `Origin` when the browser sent one, otherwise the
 * origin of `Referer`. Some privacy settings strip `Origin` from same-site
 * POSTs, so falling back to `Referer` avoids turning those into 403s.
 */
function requestOrigin(req: Request): string | null {
  const origin = req.headers.get("origin")?.trim();
  // A sandboxed iframe or a redirected cross-origin POST sends "null"; that is
  // not an origin we serve /book from, so treat it as foreign, not as absent.
  if (origin) return origin;
  const referer = req.headers.get("referer")?.trim();
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}

function originAllowed(req: Request): boolean {
  const origin = requestOrigin(req);
  if (!origin) return false; // Neither header: not a browser form post we serve.
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  return process.env.NODE_ENV !== "production" && isLocalOrigin(origin);
}

export async function POST(req: Request) {
  // Both checks are header-only and run before the rate limiter and the body
  // parse, so a cross-site or malformed request costs nothing and cannot use
  // up a real visitor's booking quota for their IP.
  if (!isJsonContentType(req)) {
    return NextResponse.json(
      { ok: false, code: "unsupported_media_type", error: "Send application/json." },
      { status: 415, headers: noStore },
    );
  }
  if (!originAllowed(req)) {
    return NextResponse.json(
      { ok: false, code: "forbidden_origin", error: "Bad request." },
      { status: 403, headers: noStore },
    );
  }

  // Rate limit next: this route writes a calendar event, a row and an email.
  const rl = await rateLimited(clientIp(req), BOOKING_LIMIT);
  if (rl.limited) return rateLimitResponse(rl);

  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json(
      { ok: false, code: "bad_request", error: "Bad request." },
      { status: 400, headers: noStore },
    );
  }

  // Honeypot: answer exactly like a success and do nothing, so a bot gets no
  // signal about which field trapped it.
  if (typeof body.company === "string" && body.company.trim()) {
    return NextResponse.json({ ok: true }, { headers: noStore });
  }

  const parsed = validateBooking(body);
  if (!parsed.ok) {
    return NextResponse.json(
      { ok: false, code: "invalid", error: "Please check the highlighted fields.", errors: parsed.errors },
      { status: 400, headers: noStore },
    );
  }
  const booking = parsed.value;

  if (!bookingConfigured()) {
    return NextResponse.json(
      { ok: false, code: "booking_unavailable", error: UNAVAILABLE },
      { status: 503, headers: noStore },
    );
  }

  const now = new Date();
  const start = new Date(Date.parse(booking.slot_start));
  const creds = readCredentials();

  // Take the slot lock BEFORE re-reading free/busy. Two requests for the same
  // slot both used to pass the re-check and both write an event, because
  // CalDAV has no compare-and-set across the check and the PUT. The claim is
  // serialized in a Durable Object, so exactly one of them gets this far.
  const claim = await claimSlot(start.getTime());
  if (!claim.ok) {
    // The lock itself is unavailable. Fail closed: a lock we cannot take is
    // not permission to skip it.
    console.error("[booking] slot claim unavailable", claim.via);
    return NextResponse.json(
      { ok: false, code: "booking_unavailable", error: UNAVAILABLE },
      { status: 503, headers: noStore },
    );
  }
  if (!claim.claimed) {
    return NextResponse.json(
      { ok: false, code: "slot_taken", error: TAKEN },
      { status: 409, headers: noStore },
    );
  }

  // Past here the claim is held, so every failure path has to give it back or
  // the slot stays blocked until the TTL expires.
  const slotStartMs = start.getTime();

  // Re-read the calendar for that day: the page's slot list may be minutes old
  // and the slot may have been taken since.
  let busy;
  try {
    const day = pacificDateOf(start);
    const busyFrom = new Date(Date.parse(`${addDays(day, -1)}T00:00:00Z`));
    const busyTo = new Date(Date.parse(`${addDays(day, 2)}T00:00:00Z`));
    busy = await fetchBusy(busyFrom, busyTo, creds, fetch);
  } catch (e) {
    console.error("[booking] free/busy re-check failed", e instanceof CalDavError ? e.status ?? "" : "");
    await releaseSlot(slotStartMs);
    return NextResponse.json(
      { ok: false, code: "booking_upstream", error: UNAVAILABLE },
      { status: 502, headers: noStore },
    );
  }

  if (!isSlotBookable(booking.slot_start, now, busy)) {
    await releaseSlot(slotStartMs);
    return NextResponse.json(
      { ok: false, code: "slot_taken", error: TAKEN },
      { status: 409, headers: noStore },
    );
  }

  const uid = eventUidForSlot(slotStartMs);
  try {
    await createEvent(
      {
        uid,
        start,
        name: booking.name,
        phone: booking.phone,
        email: booking.email,
        boat: booking.boat,
        location: booking.location,
        intent: booking.intent,
        now,
      },
      creds,
      fetch,
    );
  } catch (e) {
    const status = e instanceof CalDavError ? e.status : undefined;
    console.error("[booking] calendar write failed", status ?? "");
    await releaseSlot(slotStartMs);
    // 412 means the deterministic per-slot UID already exists, so another
    // booking won the slot: that is a conflict, not an outage. This is the
    // backstop for a race the claim should already have caught — for instance
    // across a claim TTL, or against an event the engine wrote.
    if (status === 412) {
      return NextResponse.json(
        { ok: false, code: "slot_taken", error: TAKEN },
        { status: 409, headers: noStore },
      );
    }
    return NextResponse.json(
      { ok: false, code: "booking_upstream", error: UNAVAILABLE },
      { status: 502, headers: noStore },
    );
  }

  // The event is on the calendar. The claim is deliberately NOT released: it
  // keeps covering the slot until its TTL, by which time the event is certainly
  // visible to the next free/busy read.

  // Past this point the call really is on the calendar, so neither the row nor
  // the alert may turn the visitor's booking into a failure. Both log instead.
  try {
    await insertBookedCall({ ...booking, calendar_event_uid: uid, source: "grayyachts_book" });
  } catch {
    console.error("[booking] booked call row not written for calendar event", uid);
  }

  try {
    await sendOwnerAlert(booking);
  } catch {
    console.error("[booking] owner alert not sent for calendar event", uid);
  }

  return NextResponse.json(
    { ok: true, slot_start: booking.slot_start, label: `${pacificWhen(booking.slot_start)} Pacific` },
    { headers: noStore },
  );
}
