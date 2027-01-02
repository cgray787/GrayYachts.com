/**
 * Durable copy of a /sell valuation request.
 *
 * Until 2026-10 the only record of a lead was the Resend email to Connor:
 * photos lived in that one message and nothing could pick the lead up later.
 * This writes the lead to `valuation_leads` and the photos to the public
 * `valuation-photos` Storage bucket so the n8n auto-reply (GY-010) can poll
 * for `status = 'new'` and the seller's own photo can appear in the reply.
 *
 * Plain REST on purpose: the Worker already talks to Supabase this way for
 * the newsletter, and it keeps supabase-js out of this route's bundle. Every
 * failure is logged and swallowed — storage must never block the lead email.
 */

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BUCKET = "valuation-photos";

/** The database will never accept this request as it is. */
export class LeadRefusedError extends Error {}

export type StoredPhoto = { url: string; path: string; bytes: number };

export type ValuationLeadInput = {
  /** Chosen before the first save, so saving the same lead again adds nothing. */
  id?: string;
  name: string;
  email: string;
  phone: string;
  answers: Record<string, string>;
  attribution: Record<string, string>;
  parsed?: Record<string, unknown> | null;
  /** Only for a lead restored from a backup: when the seller sent it. */
  createdAt?: string;
};

function headers(extra: Record<string, string> = {}) {
  return {
    apikey: SERVICE_KEY!,
    Authorization: `Bearer ${SERVICE_KEY}`,
    ...extra,
  };
}

export function storageConfigured(): boolean {
  return Boolean(SUPABASE_URL && SERVICE_KEY);
}

/** Insert the lead row first so a photo-upload failure still leaves a lead. */
export async function insertLead(input: ValuationLeadInput, timeoutMs = 20000): Promise<string | null> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/valuation_leads`, {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: headers({
      "Content-Type": "application/json",
      Prefer: input.id ? "return=representation,resolution=ignore-duplicates" : "return=representation",
    }),
    body: JSON.stringify({
      ...(input.id ? { id: input.id } : {}),
      status: "held", // Release only after photo uploads finish.
      name: input.name,
      email: input.email,
      phone: input.phone,
      intent: input.answers.intent ?? null,
      timeframe: input.answers.timeframe ?? null,
      length: input.answers.length ?? null,
      brand: input.answers.brand ?? null,
      year_make_model: input.answers.year_make_model ?? null,
      location: input.answers.location || null,
      existing_listing_url: input.answers.existing_listing_url || null,
      engine_hours: input.answers.engine_hours ?? null,
      condition: input.answers.condition ?? null,
      attribution: input.attribution,
      parsed: input.parsed ?? null,
      ...(input.createdAt ? { created_at: input.createdAt } : {}),
    }),
  });
  if (!res.ok) {
    // Status only, here and below: a response body can quote the seller's details.
    console.error("[valuation] lead insert failed", res.status);
    // Null means this lead itself was refused and trying again will not help.
    if ([400, 409, 422].includes(res.status)) return null;
    throw new Error(`Lead insert HTTP ${res.status}`);
  }
  const rows = (await res.json()) as { id: string }[];
  // With a chosen id, no row back means that lead is already on file.
  return rows[0]?.id ?? input.id ?? null;
}

/** Upload one base64 JPEG to `valuation-photos/<leadId>/<n>.jpg`; returns its public URL. */
export async function uploadPhoto(
  leadId: string,
  index: number,
  base64: string,
): Promise<StoredPhoto | null> {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const path = `${leadId}/${index + 1}.jpg`;
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(20000),
    headers: headers({ "Content-Type": "image/jpeg", "x-upsert": "true" }),
    body: bytes,
  });
  if (!res.ok) {
    console.error("[valuation] photo upload failed", res.status);
    return null;
  }
  return {
    url: `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${path}`,
    path,
    bytes: bytes.byteLength,
  };
}

/**
 * Saves the photos and releases the lead to the auto-reply. False when the
 * database did not confirm it after two tries: the lead is on file but still
 * "held", so the caller must leave something behind that releases it later.
 */
export async function attachPhotos(leadId: string, photos: StoredPhoto[]): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/valuation_leads?id=eq.${leadId}&status=eq.held`, {
        method: "PATCH",
        signal: AbortSignal.timeout(10000),
        headers: headers({ "Content-Type": "application/json", Prefer: "return=minimal" }),
        body: JSON.stringify({ photos, status: "new" }),
      });
      if (res.ok) return true;
      console.error("[valuation] photo attach failed", res.status);
    } catch (err) {
      console.error("[valuation] photo attach unavailable", err instanceof Error ? err.name : "unknown error");
    }
  }
  return false;
}

/** One lead by its own id. Null when it is not on file; throws when that is not known. */
export async function findLeadById(id: string): Promise<{ id: string; status: string } | null> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/valuation_leads?select=id,status&id=eq.${encodeURIComponent(id)}`, {
    signal: AbortSignal.timeout(20000),
    headers: headers(),
  });
  if ([400, 422].includes(res.status)) throw new LeadRefusedError(`Lead lookup HTTP ${res.status}`);
  if (!res.ok) throw new Error(`Lead lookup HTTP ${res.status}`);
  return ((await res.json()) as { id: string; status: string }[])[0] ?? null;
}

/**
 * The same seller and boat already on file from about the time a backup was
 * saved: the database can take a lead and still time out, or the seller may
 * have pressed send again. Throws when the answer is not known.
 */
export async function findRecentLead(
  email: string,
  yearMakeModel: string | null,
  savedAt: string,
): Promise<{ id: string; status: string } | null> {
  const at = Date.parse(savedAt);
  if (!Number.isFinite(at)) throw new LeadRefusedError("Invalid backup time");
  const query = new URLSearchParams({ select: "id,status,year_make_model", email: `eq.${email}`, limit: "20" });
  query.append("created_at", `gte.${new Date(at - 60 * 60 * 1000).toISOString()}`);
  query.append("created_at", `lte.${new Date(at + 24 * 60 * 60 * 1000).toISOString()}`);
  const res = await fetch(`${SUPABASE_URL}/rest/v1/valuation_leads?${query}`, {
    signal: AbortSignal.timeout(20000),
    headers: headers(),
  });
  if ([400, 422].includes(res.status)) throw new LeadRefusedError(`Lead lookup HTTP ${res.status}`);
  if (!res.ok) throw new Error(`Lead lookup HTTP ${res.status}`);
  const rows = (await res.json()) as { id: string; status: string; year_make_model: string | null }[];
  const same = rows.filter((row) => (row.year_make_model ?? null) === yearMakeModel);
  return same.find((row) => row.status !== "held") ?? same[0] ?? null;
}
