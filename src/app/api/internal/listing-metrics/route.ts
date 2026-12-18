import { NextResponse } from "next/server";
import { verifyListingSyncAuth } from "@/lib/internal-listing-auth";
import { photoBucket } from "@/lib/yacht-photo-store";
import type { PhotoBucket } from "@/lib/yacht-photo-store";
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

export interface SlugMetrics extends SlugInquiryMetrics {
  views: number | null;
  last_view_at: string | null;
}

export interface ListingMetricsPayload {
  ok: true;
  total_inquiries: number;
  matched_inquiries: number;
  unmatched_inquiries: number;
  by_slug: Record<string, SlugMetrics>;
  total_views: number | null;
  views_tracked_slugs: number;
  captured_at: string;
}

interface ViewCounterRecord {
  slug: string;
  views: number;
  last_view_at: string | null;
}

const VIEW_KEY_RE = /^metrics\/views\/([a-z0-9-]{1,80})\.json$/;

/**
 * Reads every per-slug view counter from R2. Best-effort: a malformed file is
 * skipped rather than aborting the whole read, and callers decide what to do
 * if the read fails outright (listing-metrics falls back to null views
 * rather than failing the inquiry data it already has).
 */
export async function loadViewCounters(bucket: PhotoBucket): Promise<Map<string, ViewCounterRecord>> {
  const result = new Map<string, ViewCounterRecord>();
  if (typeof bucket.list !== "function") return result;

  const keys: string[] = [];
  let cursor: string | undefined;
  // Safety cap at 50 pages (up to 50,000 objects) to prevent runaway loops.
  for (let page = 0; page < 50; page++) {
    const listed = await bucket.list({ prefix: "metrics/views/", cursor, limit: 1000 });
    for (const obj of listed.objects) {
      if (obj.key.endsWith(".json")) keys.push(obj.key);
    }
    if (!listed.truncated || !listed.cursor) break;
    cursor = listed.cursor;
  }

  const decoder = new TextDecoder();
  const BATCH = 20;
  for (let i = 0; i < keys.length; i += BATCH) {
    const slice = keys.slice(i, i + BATCH);
    const loaded = await Promise.all(
      slice.map(async (key): Promise<ViewCounterRecord | null> => {
        const match = VIEW_KEY_RE.exec(key);
        if (!match) return null;
        const slug = match[1];
        try {
          const obj = await bucket.get(key);
          if (!obj) return null;
          const rawText =
            typeof obj.text === "function"
              ? await obj.text()
              : decoder.decode(await obj.arrayBuffer());
          const parsed = JSON.parse(rawText) as Record<string, unknown>;
          if (typeof parsed.views !== "number" || !Number.isFinite(parsed.views) || parsed.views < 0) {
            return null;
          }
          const lastViewAt =
            typeof parsed.last_view_at === "string" && parsed.last_view_at.trim()
              ? parsed.last_view_at.trim()
              : null;
          return { slug, views: Math.floor(parsed.views), last_view_at: lastViewAt };
        } catch {
          return null;
        }
      })
    );
    for (const item of loaded) {
      if (item) result.set(item.slug, item);
    }
  }

  return result;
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
): {
  total_inquiries: number;
  matched_inquiries: number;
  unmatched_inquiries: number;
  by_slug: Record<string, SlugInquiryMetrics>;
} {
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

    // Views are read best-effort: a failure here must not turn an otherwise
    // healthy inquiries response into a 503. null distinguishes "we tried and
    // it failed" from "we tried and found nothing" (0).
    let viewCounters: Map<string, { slug: string; views: number; last_view_at: string | null }> | null = null;
    try {
      viewCounters = await loadViewCounters(bucket);
    } catch (err) {
      console.error(
        "[internal/listing-metrics] view counters failed:",
        err instanceof Error ? err.message : "unknown error"
      );
      viewCounters = null;
    }

    const bySlug: Record<string, SlugMetrics> = {};
    for (const [slug, metrics] of Object.entries(aggregated.by_slug)) {
      const view = viewCounters?.get(slug);
      bySlug[slug] = {
        ...metrics,
        views: view ? view.views : null,
        last_view_at: view ? view.last_view_at : null,
      };
    }
    if (viewCounters) {
      for (const [slug, view] of viewCounters) {
        if (bySlug[slug]) continue;
        bySlug[slug] = {
          inquiries: 0,
          last_inquiry_at: null,
          views: view.views,
          last_view_at: view.last_view_at,
        };
      }
    }

    const payload: ListingMetricsPayload = {
      ok: true,
      total_inquiries: aggregated.total_inquiries,
      matched_inquiries: aggregated.matched_inquiries,
      unmatched_inquiries: aggregated.unmatched_inquiries,
      by_slug: bySlug,
      total_views: viewCounters
        ? Array.from(viewCounters.values()).reduce((sum, v) => sum + v.views, 0)
        : null,
      views_tracked_slugs: viewCounters ? viewCounters.size : 0,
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
