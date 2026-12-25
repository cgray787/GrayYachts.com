/**
 * Durable copy of a booked call, in the same plain-REST style as
 * src/lib/valuation-store.ts: no supabase-js in the Worker bundle, every
 * failure logged and swallowed.
 *
 * The calendar event is the source of truth for whether a call exists. This
 * row is what lets the booking be read back later, so a failed insert is
 * logged loudly but never fails the request.
 *
 * Goes to the Website DB when configured (src/lib/website-db.ts), otherwise to
 * Supabase.
 */

import { isWebsiteDbConfigured, websiteDbFetch } from "@/lib/website-db";
import type { BookingIntent } from "./validate";

export type BookedCallRow = {
  name: string;
  phone: string;
  email: string;
  boat: string;
  location: string;
  intent: BookingIntent;
  /** ISO 8601 UTC start of the call. */
  slot_start: string;
  calendar_event_uid: string;
  source?: string;
};

export async function bookingStoreConfigured(): Promise<boolean> {
  return (
    Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) ||
    (await isWebsiteDbConfigured())
  );
}

export async function insertBookedCall(row: BookedCallRow): Promise<string | null> {
  // Read at call time, not module load, so a Worker secret bound late (and
  // vi.stubEnv in tests) is still seen.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const useWebsiteDb = await isWebsiteDbConfigured();
  if (!useWebsiteDb && (!url || !key)) {
    console.error("[booking] Supabase not configured; booked call not stored");
    return null;
  }

  try {
    const headers = { "Content-Type": "application/json", Prefer: "return=representation" };
    const request = {
      method: "POST",
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        name: row.name,
        phone: row.phone,
        email: row.email,
        boat: row.boat,
        location: row.location,
        intent: row.intent,
        slot_start: row.slot_start,
        calendar_event_uid: row.calendar_event_uid,
        source: row.source ?? "grayyachts_book",
      }),
    };
    const res = useWebsiteDb
      ? // The role may read back `id` only; without ?select=id the insert is refused.
        await websiteDbFetch("/booked_calls?select=id", { ...request, headers })
      : await fetch(`${url}/rest/v1/booked_calls`, {
          ...request,
          headers: { apikey: key!, Authorization: `Bearer ${key}`, ...headers },
        });
    if (!res.ok) {
      console.error("[booking] booked call insert failed", res.status);
      return null;
    }
    const rows = (await res.json()) as { id?: string }[];
    return rows[0]?.id ?? null;
  } catch {
    console.error("[booking] booked call insert could not be delivered");
    return null;
  }
}
