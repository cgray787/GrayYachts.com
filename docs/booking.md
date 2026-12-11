# Book a call (/book)

A visitor picks a 30 minute phone call slot and Connor calls them. The page URL
is `https://grayyachts.com/book`, which is what goes in the Google Business
Profile "Booking URL" field.

## How it works

1. **`public/book.html`** is served at `/book` by the Cloudflare asset handler,
   the same way `public/sell.html` is served at `/sell`. It is `noindex`: the
   page is for people who already found Connor, not for search.
2. The page asks **`GET /api/booking/availability?from=&to=`** for the visible
   month and caches the answer per month. The API returns **only open slots** —
   busy times never leave the Worker, so the page cannot leak what is on
   Connor's calendar. A day is highlighted gold only if it has an open slot.
3. **`POST /api/booking`** takes the booking. The route re-reads free/busy for
   that day before writing, so a slot taken since page load is rejected with a
   409 rather than double-booked.
4. On success the route writes the event to iCloud over CalDAV, inserts a row
   in `booked_calls`, and sends Connor one owner alert. The visitor sees the
   confirmation panel. **No email is sent to the visitor.**

Availability rules live in one place, `src/lib/booking/slots.ts`:

- Monday to Friday 9 AM to 5 PM, Saturday 9 AM to 12 PM, closed Sundays
- 30 minute slots on the half hour (last start 4:30 PM weekdays, 11:30 AM Saturday)
- at least 2 hours' notice, at most 60 days ahead
- a **15 minute buffer** either side of anything on the calendar (see below)
- all times `America/Los_Angeles`, converted through `Intl` so they stay correct
  across daylight saving changes

These are Connor's rules for /book and are deliberately not identical to
`gy-sell-engine`'s auto-booking (15 minute calls, weekdays only, 10 days
ahead). The buffer is the one rule that was aligned, because without it /book
offered the slot immediately after an engine-booked call.

### The 15 minute buffer

`BUFFER_MINUTES = 15` in `slots.ts`. A slot `[s, e)` is unavailable when it
overlaps `[busy.start - 15min, busy.end + 15min)` for any block the calendar
returned. It applies in both `generateOpenSlots` and `isSlotBookable`, so the
availability list and the pre-write re-check agree.

Worked example — a 15 minute engine call at 10:00–10:15 Pacific holds
9:45–10:30 once buffered:

| Slot | Covers | Verdict |
| --- | --- | --- |
| 9:00 | 9:00–9:30 | open, ends before 9:45 |
| 9:30 | 9:30–10:00 | **blocked**, 9:45 falls inside it |
| 10:00 | 10:00–10:30 | **blocked**, the call itself |
| 10:30 | 10:30–11:00 | open, starts exactly at the buffer end |

The buffer applies to **calendar events only**. The notice (2 hours) and
business-hours rules are untouched: a slot exactly 120 minutes out is still
offered.

Side effect worth knowing: once a /book call is on the calendar it is a
calendar event like any other, so the next read buffers it too. Two /book calls
therefore end up with at least a 15 minute gap between them.

## Modules

| File | Role |
| --- | --- |
| `src/lib/booking/slots.ts` | Hours, notice, DST-correct Pacific↔UTC, open-slot generation |
| `src/lib/booking/validate.ts` | Field validation and phone normalization |
| `src/lib/booking/caldav.ts` | iCloud CalDAV: discovery, free/busy, event write |
| `src/lib/booking/caldav-error.ts` | `CalDavError` / `CalDavConfigError`, split out to break an import cycle |
| `src/lib/booking/recurrence.ts` | Local RRULE expansion; throws on a rule it cannot expand |
| `src/lib/booking/ical-time.ts` | Civil-date arithmetic and zone-aware wall-clock → instant |
| `src/lib/booking/notify.ts` | The single owner alert via Resend |
| `src/lib/booking/store.ts` | `booked_calls` insert over Supabase REST |

## Worker secrets

Set with `npx wrangler secret put <NAME>` (names only here; never commit values):

- `ICLOUD_CALDAV_USER` — the Apple ID whose calendars are read and written
- `ICLOUD_CALDAV_APP_PASSWORD` — an **app-specific password** from
  appleid.apple.com, not the account password
- `ICLOUD_CALENDAR_NAME` — the **display name** of the calendar new events go
  to, e.g. `Work`, matched case-insensitively. A full calendar URL also works,
  but only if it is one of the URLs discovery returned for this account; any
  other URL is rejected rather than written to.

These are the same three names the `gy-sell-engine` auto-booking uses, and the
canonical ones in Infisical `/cloudflare`, so both systems share one
credential and a password rotation happens in one place. There is deliberately
no fallback to any other `ICLOUD_*` name.

Already in use elsewhere and reused here:

- `RESEND_API_KEY` — sends the owner alert
- `SUPABASE_SERVICE_ROLE_KEY` (with `NEXT_PUBLIC_SUPABASE_URL`) — writes the row

If any `ICLOUD_*` secret is missing, both routes answer 503 with
`"Booking is temporarily unavailable, please call (425) 671-8474."` and the page
hides the calendar and shows that sentence with a `tel:` link. Nothing silently
half-works.

## Fail closed, never open

A calendar read that cannot be trusted must not look like an empty calendar.
`fetchBusy` throws `CalDavError` — which both routes turn into **502
`booking_upstream`** with the phone sentence — when:

- any calendar's `REPORT` fails, or the network call itself fails;
- **discovery returns zero event calendars.** This used to return `[]`, which
  is indistinguishable from "nothing is booked", so a discovery hiccup would
  have offered every slot in the 60-day window;
- **`ICLOUD_CALENDAR_NAME` does not match any discovered calendar.** Checked at
  availability time, not only at write time: if the write target is missing the
  configuration is wrong, so the busy list is not trustworthy either, and the
  visitor learns this before filling in the form rather than after;
- a recurring event uses a rule the local expander does not support (see
  [Recurring events](#recurring-events)).

On a 502 the availability route returns **no slots at all** (not an empty
list — an error body), `POST /api/booking` refuses to book, and `public/book.html`
shows its "please call (425) 671-8474" panel.

## Recurring events

`fetchBusy` asks for `<c:expand>`, which should make iCloud return a recurring
event as concrete instances. When that works, none of the code below runs.

But a server that ignores `expand`, or an event synced in from another client,
can return a bare VEVENT still carrying its `RRULE`. The reader used to record
only `DTSTART`, so **every later occurrence of a standing weekly call looked
like an open slot**. `recurrence.ts` now expands such an event locally, inside
the same window the `REPORT` asked for.

Supported: `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY` with `INTERVAL`, `COUNT`,
`UNTIL` (DATE, UTC and floating forms), `BYDAY` (plain, plus ordinals like
`2MO` / `-1FR` for `MONTHLY` and `YEARLY`+`BYMONTH`), `BYMONTHDAY` (including
negatives), `BYMONTH`, `BYSETPOS` (`MONTHLY`), `WKST`; `EXDATE` (repeated
lines, comma lists, `TZID` and `VALUE=DATE` variants), `RDATE`; and
`RECURRENCE-ID` overrides, which replace the generated instance with the
override's own `DTSTART`/`DTEND` — or delete it when the override is cancelled
or transparent.

**Anything else throws `CalDavError`** → 502, no slots. That covers
`FREQ=HOURLY|MINUTELY|SECONDLY`, `BYWEEKNO`, `BYYEARDAY`, `BYHOUR`/`BYMINUTE`/
`BYSECOND`, and any rule that will not parse. Silently ignoring a rule is a
fail-open, and this is a booking calendar.

One exception, so an old experiment cannot close the calendar: a series whose
`UNTIL` or `COUNT=1` puts its last possible occurrence **before** the query
window is skipped without its rule being judged at all.

Occurrences are generated in the event's own wall clock and only then converted
to instants, so a 10 AM weekly call stays at 10 AM across a DST change instead
of drifting an hour. A floating or unknown-`TZID` series uses Pacific; a `Z`
`DTSTART` recurs at the same **UTC** time, per RFC 5545 3.8.5.3, so its Pacific
wall clock does shift by an hour at the change — that is the spec's answer, not
a bug. All-day recurring series follow the all-day rule above, each occurrence
covering whole Pacific days. Iteration is capped defensively.

## Request hardening on POST /api/booking

Both checks are header-only and run **before** the rate limiter and before the
body is parsed, so a cross-site or malformed request costs nothing and cannot
burn a real visitor's 5-per-hour quota for their IP.

1. **`Content-Type` must be `application/json`** (a `charset` parameter is
   fine, matching is case-insensitive). Anything else is
   `415 {ok:false, code:"unsupported_media_type"}`. A cross-site HTML form can
   only send `text/plain`, `application/x-www-form-urlencoded` or
   `multipart/form-data`, and `req.json()` used to parse a JSON-shaped
   `text/plain` body happily — which is exactly the CSRF shape. Requiring JSON
   removes that path.
2. **`Origin` must be `https://grayyachts.com` or
   `https://www.grayyachts.com`.** `http://localhost:*` and
   `http://127.0.0.1:*` are also accepted when `NODE_ENV !== "production"`, for
   `next dev` and `wrangler preview`. A missing `Origin` falls back to the
   origin of `Referer`, because some privacy settings strip `Origin` from
   same-site POSTs. Neither header, a foreign origin, or the literal `null`
   origin is `403 {ok:false, code:"forbidden_origin"}`. `Origin` wins when both
   are present, so a friendly `Referer` cannot rescue a foreign `Origin`.

### Line separators

U+2028 LINE SEPARATOR, U+2029 PARAGRAPH SEPARATOR and U+0085 NEXT LINE are
stripped in three places:

- `validate.ts` `clean()` — named in `LINE_SEPARATORS` and applied to every
  text field. U+0085 was already inside the C0/C1 range and U+2028/U+2029 were
  already collapsed by the whitespace rule, so this was already happening; it
  is now explicit and tested rather than incidental.
- `escapeIcsText` in `caldav.ts` — folded to a space before RFC 5545 escaping,
  so no caller can get one into the iCalendar body by going round validation.
- the owner-alert subject in `notify.ts` — the one place a visitor-supplied
  name goes out unescaped.

iCloud splits content lines only on CRLF, so these were never an injection
vector against it; the point is that they do end a line for other readers of
the same ICS.

## Migration

`supabase/migrations/009_booked_calls.sql` creates `public.booked_calls`
(service-role only, RLS on with no policies). Apply it by pasting it into the
Supabase SQL editor, then run the commented verification queries at the bottom
of the file. Until it is applied, bookings still work — the calendar event is
the source of truth — but the insert fails and is logged.

## Smoke test after deploy

1. `ICLOUD_CALDAV_USER=… ICLOUD_CALDAV_APP_PASSWORD=… ICLOUD_CALENDAR_NAME=… npx
   tsx scripts/booking-caldav-check.ts`. Read-only: it prints the calendar names
   it found, whether the booking calendar resolves, and the number of busy
   blocks in the next 7 days. No event details, no credentials.
2. Open `https://grayyachts.com/book` on a phone and a desktop. The first day
   with openings should be preselected and times should be Pacific even if your
   device is not.
3. `curl "https://grayyachts.com/api/booking/availability?from=<today>&to=<today+7>"`
   and confirm `ok: true` with slots, and that no event titles appear.
4. Book a real slot against a throwaway name. Check: the event appears on the
   `ICLOUD_CALENDAR_NAME` calendar with the lead details in the description
   and a 15 minute alert; Connor gets one email; a row appears in
   `booked_calls`. Then delete the test event from the calendar.
5. Try to book the same slot twice in two tabs. The second should say the time
   was just taken and refresh that day.

## Known limits

- **Small race between two simultaneous bookings.** The slot is re-checked
  immediately before the write, but CalDAV has no compare-and-set across the
  check and the `PUT`. Two people confirming the same slot within the same
  second can both succeed. At this volume the window is tiny and the cost is a
  double-booked half hour, so it is accepted rather than solved with a lock.
- **Cancelled and transparent events are ignored**, matching how calendars
  treat them: `STATUS:CANCELLED` and `TRANSP:TRANSPARENT` do not hold time.

## How calendar times are read

`parseBusyFromIcs` in `caldav.ts` turns iCalendar values into UTC instants:

- `DTSTART:20261026T170000Z` — a `Z` value is UTC, used as-is.
- `DTSTART;TZID=America/New_York:20261026T130000` — converted through that
  zone, DST included.
- `DTSTART:20261026T100000` — a **floating** time (no `Z`, no `TZID`). RFC 5545
  leaves it to the reader's local time; the reader here is Connor, so it is read
  as `America/Los_Angeles`. A floating 10:00 AM blocks 10:00–11:00 Pacific in
  both PDT and PST. Reading it as UTC (the earlier behaviour) put it eight hours
  early, at 2:00 AM Pacific, where it blocked nothing.
- An **unknown or malformed `TZID`** also falls back to Pacific. That keeps the
  block roughly where the event really is; dropping it would open a slot that is
  genuinely busy.
- `DTSTART;VALUE=DATE:20261026` — an **all-day** event (a bare 8-digit date
  counts too). It is busy for the whole Pacific day, from that day's Pacific
  midnight to `DTEND`'s Pacific midnight. `DTEND` is exclusive (RFC 5545
  3.6.1), so `DTSTART 20261026` / `DTEND 20261027` is the 26th only; with no
  `DTEND` and no `DURATION` the event is one day. Midnight-to-midnight is 23 or
  25 hours on a DST-change day, and the bounds are computed that way rather
  than by adding 24 hours. So an all-day "Out of office" or a boat-show entry
  closes those days to bookings — the same reading `gy-sell-engine` uses, so
  the two systems agree on which days are busy. To mark a day without closing
  it, make the all-day event `TRANSP:TRANSPARENT`.
- **CalDAV behaviour is unverified against live iCloud.** Everything here is
  tested against a mocked server; no iCloud credentials existed when it was
  written. The discovery shape (principal → calendar-home-set → calendars, with
  the home often on a `pNN-caldav.icloud.com` shard) and the `<c:expand>`
  recurring-event expansion follow the specs and Apple's documented behaviour,
  but the first run with real credentials should be treated as the real test —
  start with the read-only script above.
- **Free/busy reads every event calendar**, not just the booking one, so a
  conflict on any calendar hides the slot. Reminder-only (VTODO) calendars are
  skipped.
