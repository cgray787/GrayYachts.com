/**
 * The one owner alert for a booked call.
 *
 * This mirrors the Resend call in src/app/api/inquiry/route.ts rather than
 * sharing a helper, because the repo has no shared email module and the
 * inquiry/valuation routes are not in scope to refactor. Failure is logged
 * without secrets and swallowed: the calendar event already exists, so a mail
 * outage must not turn a real booking into an error for the visitor.
 */

import { TZ } from "./slots";
import { LINE_SEPARATORS, type BookingInput } from "./validate";

const TO = "connor@grayyachts.com";
const FROM = "Gray Yachts Website <onboarding@resend.dev>";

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
 * validate.ts already strips them from every field, and Resend takes the
 * subject as JSON rather than as a raw mail header, so this is belt and
 * braces: the subject is the one place a visitor-supplied name goes out
 * unescaped, and a line separator there would be a header-injection shape if
 * anything downstream ever serialized it into a real header.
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
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.error("[booking] RESEND_API_KEY not configured; owner alert skipped");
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
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(20000),
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM,
        to: [TO],
        reply_to: booking.email,
        subject,
        html,
      }),
    });
    if (!res.ok) {
      console.error("[booking] owner alert failed", res.status);
      return false;
    }
    return true;
  } catch {
    // No error value logged: it can carry the request, including the header.
    console.error("[booking] owner alert could not be delivered");
    return false;
  }
}
