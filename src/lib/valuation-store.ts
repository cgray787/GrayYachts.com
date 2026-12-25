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
 *
 * When the Website DB is configured (src/lib/website-db.ts) the row goes there
 * and the photos go to the YACHT_PHOTOS R2 bucket; Supabase is the fallback
 * for when it is not configured, not for when it fails. The website role cannot
 * touch valuation_leads itself: one function inserts a held lead and returns a
 * one-time token, and a second takes that token to attach photos and release it.
 */

import { isWebsiteDbConfigured, websiteDbFetch } from "@/lib/website-db";
import { photoBucket } from "@/lib/yacht-photo-store";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
/** Supabase Storage bucket name, and the key prefix inside the R2 bucket. */
const BUCKET = "valuation-photos";
/** Absolute because the auto-reply email embeds it (served by /api/listings/photos/[...key]). */
const R2_PHOTO_ORIGIN = "https://grayyachts.com/api/listings/photos";
const TIMEOUT_MS = 20000;

/**
 * Lead id -> one-time attach token (a credential: never log it). Memory is
 * enough because one request inserts the lead and then attaches its photos.
 */
const attachTokens = new Map<string, string>();

export type StoredPhoto = { url: string; path: string; bytes: number };

export type ValuationLeadInput = {
  name: string;
  email: string;
  phone: string;
  answers: Record<string, string>;
  attribution: Record<string, string>;
  parsed?: Record<string, unknown> | null;
};

function headers(extra: Record<string, string> = {}) {
  return {
    apikey: SERVICE_KEY!,
    Authorization: `Bearer ${SERVICE_KEY}`,
    ...extra,
  };
}

/** Async because the VPC binding is only visible through the Cloudflare context. */
export async function storageConfigured(): Promise<boolean> {
  return Boolean(SUPABASE_URL && SERVICE_KEY) || (await isWebsiteDbConfigured());
}

/** Name only: a JSON parse error's message quotes the body, which may hold the token. */
function errorName(err: unknown): string {
  return err instanceof Error ? err.name : "unknown error";
}

function callFunction(name: string, args: Record<string, unknown>): Promise<Response> {
  return websiteDbFetch(`/rpc/${name}`, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
}

/** R2 calls take no AbortSignal, and a hung one would hold up the lead email. */
function withTimeout<T>(work: Promise<T>): Promise<T> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
  ]);
}

/** Insert the lead row first so a photo-upload failure still leaves a lead. */
export async function insertLead(input: ValuationLeadInput): Promise<string | null> {
  const lead = {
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
  };

  if (await isWebsiteDbConfigured()) {
    try {
      const res = await callFunction("gy_web_insert_valuation_lead", { payload: lead });
      if (!res.ok) {
        // Status only: a constraint error can quote the seller's details.
        console.error("[valuation] lead insert failed", res.status);
        return null;
      }
      // Null when the duplicate-lead trigger dropped the insert: nothing was stored.
      const saved = (await res.json()) as { id?: string; attach_token?: string } | null;
      if (!saved?.id) return null;
      if (saved.attach_token) attachTokens.set(saved.id, saved.attach_token);
      return saved.id;
    } catch (err) {
      console.error("[valuation] lead insert failed", errorName(err));
      return null;
    }
  }

  const res = await fetch(`${SUPABASE_URL}/rest/v1/valuation_leads`, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: headers({
      "Content-Type": "application/json",
      Prefer: "return=representation",
    }),
    body: JSON.stringify(lead),
  });
  if (!res.ok) {
    console.error("[valuation] lead insert failed", res.status, await res.text());
    return null;
  }
  const rows = (await res.json()) as { id: string }[];
  return rows[0]?.id ?? null;
}

/** Upload one base64 JPEG to `valuation-photos/<leadId>/<n>.jpg`; returns its public URL. */
export async function uploadPhoto(
  leadId: string,
  index: number,
  base64: string,
): Promise<StoredPhoto | null> {
  const path = `${leadId}/${index + 1}.jpg`;

  if (await isWebsiteDbConfigured()) {
    try {
      const jpeg = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const key = `${BUCKET}/${path}`;
      const bucket = await photoBucket();
      await withTimeout(bucket.put(key, jpeg.buffer, { httpMetadata: { contentType: "image/jpeg" } }));
      return { url: `${R2_PHOTO_ORIGIN}/${key}`, path, bytes: jpeg.byteLength };
    } catch (err) {
      console.error("[valuation] photo upload failed", err instanceof Error ? err.message : "unknown error");
      return null;
    }
  }

  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: headers({ "Content-Type": "image/jpeg", "x-upsert": "true" }),
    body: bytes,
  });
  if (!res.ok) {
    console.error("[valuation] photo upload failed", res.status, await res.text());
    return null;
  }
  return {
    url: `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${path}`,
    path,
    bytes: bytes.byteLength,
  };
}

/** Saves the photo list and releases the held lead to the auto-reply queue. */
export async function attachPhotos(leadId: string, photos: StoredPhoto[]): Promise<void> {
  if (await isWebsiteDbConfigured()) {
    const token = attachTokens.get(leadId);
    if (!token) {
      console.error("[valuation] photo attach failed: no attach token for this lead");
      return;
    }
    try {
      const res = await callFunction("gy_web_attach_lead_photos", {
        p_id: leadId,
        p_token: token,
        p_photos: photos,
      });
      if (!res.ok) console.error("[valuation] photo attach failed", res.status);
      else if ((await res.json()) !== true) console.error("[valuation] photo attach refused");
    } catch (err) {
      console.error("[valuation] photo attach failed", errorName(err));
    } finally {
      attachTokens.delete(leadId);
    }
    return;
  }

  const res = await fetch(`${SUPABASE_URL}/rest/v1/valuation_leads?id=eq.${leadId}`, {
    method: "PATCH",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: headers({ "Content-Type": "application/json", Prefer: "return=minimal" }),
    body: JSON.stringify({ photos, status: "new" }),
  });
  if (!res.ok) {
    console.error("[valuation] photo attach failed", res.status, await res.text());
  }
}
