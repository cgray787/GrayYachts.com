import { NextResponse } from "next/server";
import { verifyListingSyncAuth } from "@/lib/internal-listing-auth";
import { photoBucket } from "@/lib/yacht-photo-store";
import { getLiveFleet } from "@/lib/fleet-live";
import type { Vessel } from "@/lib/fleet";

export const dynamic = "force-dynamic";

export interface InquiryRecordSummary {
  vessel?: string | null;
  received_at?: string | null;
}

export interface SlugInquiryMetrics {
  inquiries: number;
  last_inquiry_at: string | null;
}

export interface ListingMetricsPayload {
  ok: true;
  total_inquiries: number;
  matched_inquiries: number;
  unmatched_inquiries: number;
  by_slug: Record<string, SlugInquiryMetrics>;
  captured_at: string;
}

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Matches a stored R2 inquiry's `vessel` string (e.g.
 * "2023 Custom Norsco Aluminum Patrol — R/V Poulsbo" or "poulsbo") back to a
 * vessel slug from the live + static fleet.
 */
export function matchInquiryToSlug(vesselText: string, fleet: Vessel[]): string | null {
  const raw = vesselText.trim();
  if (!raw) return null;

  const lower = raw.toLowerCase();
  const norm = normalize(raw);

  // 1. Direct slug match (exact or dashed slug appearing inside string)
  for (const v of fleet) {
    if (!v.slug) continue;
    const slugLower = v.slug.toLowerCase();
    if (lower === slugLower || norm === normalize(slugLower)) {
      return v.slug;
    }
  }

  // 2. Vessel name match (handles "2023 Make — R/V Poulsbo" or bare "R/V Poulsbo")
  for (const v of fleet) {
    if (!v.slug) continue;
    const nameNorm = normalize(v.name);
    if (nameNorm && (norm === nameNorm || norm.includes(nameNorm))) {
      return v.slug;
    }
  }

  // 3. Year + make match
  for (const v of fleet) {
    if (!v.slug) continue;
    const ymNorm = normalize(`${v.year} ${v.make}`);
    if (ymNorm && norm.includes(ymNorm)) {
      return v.slug;
    }
  }

  return null;
}

/**
 * Aggregates inquiry records into per-slug counts with zero PII retained.
 */
export function aggregateInquiryMetrics(
  records: InquiryRecordSummary[],
  fleet: Vessel[]
): Omit<ListingMetricsPayload, "ok" | "captured_at"> {
  const bySlug: Record<string, SlugInquiryMetrics> = {};
  let matched = 0;
  let unmatched = 0;

  for (const rec of records) {
    const slug = rec.vessel ? matchInquiryToSlug(rec.vessel, fleet) : null;
    if (!slug) {
      unmatched++;
      continue;
    }
    matched++;
    const ts = typeof rec.received_at === "string" && rec.received_at.trim() ? rec.received_at.trim() : null;
    const current = bySlug[slug];
    if (!current) {
      bySlug[slug] = { inquiries: 1, last_inquiry_at: ts };
    } else {
      current.inquiries += 1;
      if (ts && (!current.last_inquiry_at || ts > current.last_inquiry_at)) {
        current.last_inquiry_at = ts;
      }
    }
  }

  return {
    total_inquiries: records.length,
    matched_inquiries: matched,
    unmatched_inquiries: unmatched,
    by_slug: bySlug,
  };
}

export async function GET(request: Request) {
  const auth = await verifyListingSyncAuth(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  }

  try {
    const [bucket, fleet] = await Promise.all([photoBucket(), getLiveFleet()]);
    if (typeof bucket.list !== "function") {
      return NextResponse.json(
        { ok: false, error: "R2 list capability is unavailable." },
        { status: 503 }
      );
    }

    const keys: string[] = [];
    let cursor: string | undefined;
    // Safety cap at 50 pages (up to 50,000 objects) to prevent runaway loops.
    for (let page = 0; page < 50; page++) {
      const listed = await bucket.list({ prefix: "inquiries/", cursor, limit: 1000 });
      for (const obj of listed.objects) {
        if (obj.key.endsWith(".json")) keys.push(obj.key);
      }
      if (!listed.truncated || !listed.cursor) break;
      cursor = listed.cursor;
    }

    const records: InquiryRecordSummary[] = [];
    const decoder = new TextDecoder();
    // Read in small batches to keep Worker concurrency bounded.
    const BATCH = 20;
    for (let i = 0; i < keys.length; i += BATCH) {
      const slice = keys.slice(i, i + BATCH);
      const loaded = await Promise.all(
        slice.map(async (key) => {
          try {
            const obj = await bucket.get(key);
            if (!obj) return null;
            const rawText =
              typeof obj.text === "function"
                ? await obj.text()
                : decoder.decode(await obj.arrayBuffer());
            const parsed = JSON.parse(rawText) as Record<string, unknown>;
            return {
              vessel: typeof parsed.vessel === "string" ? parsed.vessel : null,
              received_at: typeof parsed.received_at === "string" ? parsed.received_at : null,
            } satisfies InquiryRecordSummary;
          } catch {
            return null;
          }
        })
      );
      for (const item of loaded) {
        if (item) records.push(item);
      }
    }

    const aggregated = aggregateInquiryMetrics(records, fleet);
    const payload: ListingMetricsPayload = {
      ok: true,
      ...aggregated,
      captured_at: new Date().toISOString(),
    };

    return NextResponse.json(payload, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    console.error(
      "[internal/listing-metrics] failed:",
      err instanceof Error ? err.message : "unknown error"
    );
    return NextResponse.json(
      { ok: false, error: "Could not read listing metrics." },
      { status: 503 }
    );
  }
}
