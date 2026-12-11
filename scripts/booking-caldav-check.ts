#!/usr/bin/env tsx
/**
 * Read-only check that the /book CalDAV wiring can see Connor's calendars.
 *
 *   ICLOUD_CALDAV_USER=... ICLOUD_CALDAV_APP_PASSWORD=... ICLOUD_CALENDAR_NAME=... \
 *     npx tsx scripts/booking-caldav-check.ts
 *
 * Prints calendar names, whether the configured booking calendar resolves, and
 * how many busy blocks sit in the next 7 days. It never prints event titles,
 * attendees, times or any credential: the point is to prove connectivity and
 * configuration, not to dump a private calendar to a terminal.
 *
 * Writes nothing. The only way to create an event is through POST /api/booking.
 */

import {
  CalDavConfigError,
  CalDavError,
  discover,
  fetchBusy,
  readCredentials,
  resolveBookingCalendar,
} from "../src/lib/booking/caldav";

async function main() {
  let creds;
  try {
    creds = readCredentials();
  } catch (e) {
    if (e instanceof CalDavConfigError) {
      console.error(`Not configured: ${e.message}`);
      console.error("Set the three ICLOUD_CALDAV_/ICLOUD_CALENDAR_NAME variables in the environment and run again.");
      process.exit(2);
    }
    throw e;
  }

  console.log(`Account: ${creds.username.replace(/^(.).*(@.*)$/, "$1***$2")}`);

  const { calendarHome, calendars } = await discover(creds, fetch, { force: true });
  console.log(`Calendar home host: ${new URL(calendarHome).host}`);
  console.log(`Event calendars found: ${calendars.length}`);
  for (const c of calendars) console.log(`  - ${c.displayName || "(unnamed)"}`);

  const target = resolveBookingCalendar(calendars, creds.bookingCalendar);
  if (!target) {
    console.error(`\nBooking calendar "${creds.bookingCalendar}" did NOT resolve.`);
    console.error("ICLOUD_CALENDAR_NAME must match a display name above, or be one of their full URLs.");
    process.exit(1);
  }
  console.log(`\nBooking calendar resolves: ${target.displayName || target.url}`);

  const from = new Date();
  const to = new Date(from.getTime() + 7 * 86_400_000);
  const busy = await fetchBusy(from, to, creds, fetch);
  console.log(`Busy blocks in the next 7 days: ${busy.length}`);
  console.log("\nRead-only check complete. Nothing was written.");
}

main().catch(e => {
  if (e instanceof CalDavError) {
    console.error(`CalDAV error: ${e.message}${e.status ? ` (status ${e.status})` : ""}`);
    process.exit(1);
  }
  console.error("Unexpected failure while checking the calendar connection.");
  process.exit(1);
});
