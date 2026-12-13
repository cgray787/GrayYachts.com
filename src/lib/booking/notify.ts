/**
 * The one owner alert for a booked call.
 *
 * Sends through the shared Gmail helper (src/lib/gmail-send.ts), which pins the
 * recipient to Connor's address. Failure is logged without secrets and
 * swallowed: the calendar event already exists, so a mail outage must not turn
 * a real booking into an error for the visitor.
 */

import { TZ } from "./slots";
import { LINE_SEPARATORS, type BookingInput } from "./validate";
import { gmailCredsFromEnv, sendOwnerMail, GmailSendError } from "../gmail-send";

const FROM_NAME = "Gray Yachts Website";

const whenFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ,
  weekday: "long",
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * U+2028, U+2029 and U+0085 out of the subject line.
 *
 * validate.ts already strips them from every field and gmail-send.ts strips
 * them again when it builds the header, so this is belt and braces — but the
 * subject is now serialized into a real mail header, so it is the layer that
 * keeps a visitor-supplied name from looking like header injection.
 */
function singleLine(s: string) {
  return s.replace(LINE_SEPARATORS, " ").replace(/\s+/g, " ").trim();
}

/** "Monday, January 5 at 9:30 AM" in Pacific. */
export function pacificWhen(slotStart: string): string {
  const d = new Date(Date.parse(slotStart));
  if (Number.isNaN(d.getTime())) return slotStart;
  return whenFormatter.format(d);
}

export async function sendOwnerAlert(
  booking: BookingInput,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const creds = gmailCredsFromEnv(process.env);
  if (!creds) {
    console.error("[booking] Gmail credentials not configured; owner alert skipped");
    return false;
  }

  const when = pacificWhen(booking.slot_start);
  const subject = singleLine(
    `New booked call: ${booking.name}, ${booking.intent} (${when} Pacific)`,
  );
  const html = [
    `<p><strong>When:</strong> ${esc(when)} Pacific</p>`,
    `<p><strong>Name:</strong> ${esc(booking.name)}</p>`,
    `<p><strong>Phone:</strong> ${esc(booking.phone)}</p>`,
    `<p><strong>Email:</strong> ${esc(booking.email)}</p>`,
    `<p><strong>Boat:</strong> ${esc(booking.boat)}</p>`,
    `<p><strong>Boat location:</strong> ${esc(booking.location)}</p>`,
    `<p><strong>Selling or buying:</strong> ${esc(booking.intent)}</p>`,
    `<hr><p style="color:#888;font-size:12px">Booked via grayyachts.com/book. The call is on your calendar.</p>`,
  ].join("");

  try {
    await sendOwnerMail(
      creds,
      { fromName: FROM_NAME, replyTo: booking.email, subject, html },
      fetchImpl,
    );
    return true;
  } catch (error) {
    // Status only, as before. The error value itself is never logged: it can
    // carry the request, including the header.
    const status = error instanceof GmailSendError ? error.status : undefined;
    if (status) console.error("[booking] owner alert failed", status);
    else console.error("[booking] owner alert could not be delivered");
    return false;
  }
}
