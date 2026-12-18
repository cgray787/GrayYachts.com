import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { PhotoBucket } from "@/lib/yacht-photo-store";

const { revalidatePathMock, getBucketMock, getLiveFleetMock } = vi.hoisted(() => ({
  revalidatePathMock: vi.fn(),
  getBucketMock: vi.fn(),
  getLiveFleetMock: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: revalidatePathMock,
}));

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: vi.fn(async () => ({ env: {} })),
}));

vi.mock("@/lib/yacht-photo-store", () => ({
  photoBucket: getBucketMock,
}));

vi.mock("@/lib/fleet-live", () => ({
  getLiveFleet: getLiveFleetMock,
}));

import { GET as getPhoto } from "@/app/api/listings/photos/[...key]/route";
import { POST as uploadPhoto } from "@/app/api/internal/listings/photos/route";
import { POST as revalidateListings } from "@/app/api/listings/revalidate/route";
import {
  GET as getListingMetrics,
  aggregateInquiryMetrics,
  matchInquiryToSlug,
} from "@/app/api/internal/listing-metrics/route";
import type { Vessel } from "@/lib/fleet";

function makeMemoryBucket(initial: Record<string, { bytes: Uint8Array; contentType: string }> = {}) {
  const store = new Map<string, { bytes: Uint8Array; contentType: string }>(Object.entries(initial));
  const bucket: PhotoBucket & { store: typeof store } = {
    store,
    async get(key: string) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        httpMetadata: { contentType: entry.contentType },
        async arrayBuffer() {
          return entry.bytes.buffer.slice(
            entry.bytes.byteOffset,
            entry.bytes.byteOffset + entry.bytes.byteLength
          ) as ArrayBuffer;
        },
        async text() {
          return new TextDecoder().decode(entry.bytes);
        },
      };
    },
    async put(key: string, value: ArrayBuffer, options: { httpMetadata: { contentType: string } }) {
      store.set(key, { bytes: new Uint8Array(value), contentType: options.httpMetadata.contentType });
    },
    async list(options?: { prefix?: string; cursor?: string; limit?: number }) {
      const prefix = options?.prefix ?? "";
      const keys = Array.from(store.keys()).filter((k) => k.startsWith(prefix)).sort();
      return {
        objects: keys.map((key) => ({ key })),
        truncated: false,
      };
    },
  };
  return bucket;
}

describe("auto-publish listing API routes", () => {
  const origSecret = process.env.LISTING_SYNC_SECRET;

  beforeEach(() => {
    process.env.LISTING_SYNC_SECRET = "test-sync-secret-123";
    revalidatePathMock.mockClear();
    getBucketMock.mockReset();
    getLiveFleetMock.mockReset();
  });

  afterEach(() => {
    if (origSecret !== undefined) process.env.LISTING_SYNC_SECRET = origSecret;
    else delete process.env.LISTING_SYNC_SECRET;
  });

  it("GET /api/listings/photos/[...key] serves R2 images with immutable cache and blocks inquiries/", async () => {
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const bucket = makeMemoryBucket({
      "listings/salish-star/hero.jpg": { bytes: jpgBytes, contentType: "image/jpeg" },
      "inquiries/2026-12-18-1.json": {
        bytes: new TextEncoder().encode(JSON.stringify({ name: "Test", email: "t@example.com" })),
        contentType: "application/json",
      },
    });
    getBucketMock.mockResolvedValue(bucket);

    const okRes = await getPhoto(new Request("https://grayyachts.com/api/listings/photos/listings/salish-star/hero.jpg"), {
      params: Promise.resolve({ key: ["listings", "salish-star", "hero.jpg"] }),
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Content-Type")).toBe("image/jpeg");
    expect(okRes.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(new Uint8Array(await okRes.arrayBuffer())).toEqual(jpgBytes);

    const blockedRes = await getPhoto(new Request("https://grayyachts.com/api/listings/photos/inquiries/2026-12-18-1.json"), {
      params: Promise.resolve({ key: ["inquiries", "2026-12-18-1.json"] }),
    });
    expect(blockedRes.status).toBe(400);

    const traversalRes = await getPhoto(new Request("https://grayyachts.com/api/listings/photos/.."), {
      params: Promise.resolve({ key: ["listings", "..", "secret.jpg"] }),
    });
    expect(traversalRes.status).toBe(400);

    const missingRes = await getPhoto(new Request("https://grayyachts.com/api/listings/photos/listings/none.jpg"), {
      params: Promise.resolve({ key: ["listings", "none.jpg"] }),
    });
    expect(missingRes.status).toBe(404);
  });

  it("POST /api/internal/listings/photos enforces auth and uploads image to R2", async () => {
    const bucket = makeMemoryBucket();
    getBucketMock.mockResolvedValue(bucket);

    const unauth = await uploadPhoto(
      new Request("https://grayyachts.com/api/internal/listings/photos?slug=salish-star", {
        method: "POST",
        headers: { "Content-Type": "image/jpeg" },
        body: new Uint8Array([0xff, 0xd8, 0xff]),
      })
    );
    expect(unauth.status).toBe(401);

    const ok = await uploadPhoto(
      new Request("https://grayyachts.com/api/internal/listings/photos?slug=Salish%20Star", {
        method: "POST",
        headers: {
          Authorization: "Bearer test-sync-secret-123",
          "Content-Type": "image/webp",
        },
        body: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00]),
      })
    );
    expect(ok.status).toBe(201);
    const json = (await ok.json()) as { ok: boolean; r2_key: string; url: string; contentType: string; bytes: number };
    expect(json.ok).toBe(true);
    expect(json.r2_key).toMatch(/^listings\/salish-star\/.*\.webp$/);
    expect(json.url).toBe(`https://grayyachts.com/api/listings/photos/${json.r2_key}`);
    expect(json.contentType).toBe("image/webp");
    expect(json.bytes).toBe(6);
    expect(bucket.store.has(json.r2_key)).toBe(true);
  });

  it("POST /api/listings/revalidate enforces auth and revalidates /fleet and /fleet/[slug]", async () => {
    const unauth = await revalidateListings(
      new Request("https://grayyachts.com/api/listings/revalidate", {
        method: "POST",
        body: JSON.stringify({ slug: "salish-star" }),
      })
    );
    expect(unauth.status).toBe(401);

    const ok = await revalidateListings(
      new Request("https://grayyachts.com/api/listings/revalidate", {
        method: "POST",
        headers: {
          Authorization: "Bearer test-sync-secret-123",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ slug: "salish-star" }),
      })
    );
    expect(ok.status).toBe(200);
    const data = (await ok.json()) as { ok: boolean; revalidated: string[] };
    expect(data.revalidated).toEqual(["/fleet", "/fleet/salish-star"]);
    expect(revalidatePathMock).toHaveBeenCalledWith("/fleet");
    expect(revalidatePathMock).toHaveBeenCalledWith("/fleet/salish-star");
  });

  it("GET /api/internal/listing-metrics aggregates R2 inquiries per slug without PII", async () => {
    const fleet: Vessel[] = [
      {
        name: "M/V Salish Star",
        slug: "salish-star",
        year: 2021,
        make: "Ranger Tugs R-29 CB",
        length: "29'",
        location: "Gig Harbor, WA",
        price: "$265,000",
        image: "/api/listings/photos/listings/salish-star/hero.jpg",
        gallery: [],
      },
    ];
    getLiveFleetMock.mockResolvedValue(fleet);

    const bucket = makeMemoryBucket({
      "inquiries/2026-12-17T10:00:00Z-a.json": {
        bytes: new TextEncoder().encode(
          JSON.stringify({
            id: "a",
            received_at: "2026-12-17T10:00:00Z",
            name: "Synthetic Buyer",
            email: "buyer@example.com",
            phone: "555-0100",
            vessel: "2021 Ranger Tugs R-29 CB — M/V Salish Star",
            message: "Interested in seeing this boat.",
          })
        ),
        contentType: "application/json",
      },
      "inquiries/2026-12-18T02:00:00Z-b.json": {
        bytes: new TextEncoder().encode(
          JSON.stringify({
            id: "b",
            received_at: "2026-12-18T02:00:00Z",
            name: "Another Buyer",
            email: "other@example.com",
            vessel: "salish-star",
            message: "Still available?",
          })
        ),
        contentType: "application/json",
      },
      "inquiries/2026-12-18T03:00:00Z-c.json": {
        bytes: new TextEncoder().encode(
          JSON.stringify({
            id: "c",
            received_at: "2026-12-18T03:00:00Z",
            name: "General Contact",
            email: "gen@example.com",
            vessel: "",
            message: "Looking to sell my boat.",
          })
        ),
        contentType: "application/json",
      },
    });
    getBucketMock.mockResolvedValue(bucket);

    const res = await getListingMetrics(
      new Request("https://grayyachts.com/api/internal/listing-metrics", {
        headers: { Authorization: "Bearer test-sync-secret-123" },
      })
    );
    expect(res.status).toBe(200);
    const raw = await res.text();
    // Zero PII in payload
    expect(raw).not.toContain("buyer@example.com");
    expect(raw).not.toContain("Synthetic Buyer");
    expect(raw).not.toContain("555-0100");

    const payload = JSON.parse(raw) as {
      ok: boolean;
      total_inquiries: number;
      matched_inquiries: number;
      unmatched_inquiries: number;
      by_slug: Record<string, { inquiries: number; last_inquiry_at: string | null }>;
    };
    expect(payload.ok).toBe(true);
    expect(payload.total_inquiries).toBe(3);
    expect(payload.matched_inquiries).toBe(2);
    expect(payload.unmatched_inquiries).toBe(1);
    expect(payload.by_slug["salish-star"]).toEqual({
      inquiries: 2,
      last_inquiry_at: "2026-12-18T02:00:00Z",
      views: null,
      last_view_at: null,
    });

    // Direct helper check
    expect(matchInquiryToSlug("2021 Ranger Tugs R-29 CB", fleet)).toBe("salish-star");
    const agg = aggregateInquiryMetrics([{ vessel: "Unknown Boat" }], fleet);
    expect(agg.unmatched_inquiries).toBe(1);
  });
});
