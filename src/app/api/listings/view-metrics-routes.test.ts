import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { PhotoBucket } from "@/lib/yacht-photo-store";
import type { Vessel } from "@/lib/fleet";

const { getBucketMock, getLiveFleetMock } = vi.hoisted(() => ({
  getBucketMock: vi.fn(),
  getLiveFleetMock: vi.fn(),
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
import { POST as postView, isBotUserAgent, isValidViewSlug } from "@/app/api/listings/view/route";
import { GET as getListingMetrics } from "@/app/api/internal/listing-metrics/route";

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

function jsonBytes(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value));
}

const FLEET: Vessel[] = [
  {
    name: "M/V Poulsbo",
    slug: "poulsbo",
    year: 2023,
    make: "Custom Norsco Aluminum Patrol",
    length: "45'",
    location: "Poulsbo, WA",
    price: "$895,000",
    image: "/api/listings/photos/listings/poulsbo/hero.jpg",
    gallery: [],
  },
];

describe("listing view tracking", () => {
  const origSecret = process.env.LISTING_SYNC_SECRET;

  beforeEach(() => {
    process.env.LISTING_SYNC_SECRET = "test-sync-secret-123";
    getBucketMock.mockReset();
    getLiveFleetMock.mockReset();
    getLiveFleetMock.mockResolvedValue(FLEET);
  });

  afterEach(() => {
    if (origSecret !== undefined) process.env.LISTING_SYNC_SECRET = origSecret;
    else delete process.env.LISTING_SYNC_SECRET;
  });

  describe("helpers", () => {
    it("isValidViewSlug accepts only lowercase-dash slugs of length 1-80", () => {
      expect(isValidViewSlug("poulsbo")).toBe(true);
      expect(isValidViewSlug("poulsbo-45")).toBe(true);
      expect(isValidViewSlug("")).toBe(false);
      expect(isValidViewSlug("a".repeat(81))).toBe(false);
      expect(isValidViewSlug("Poulsbo")).toBe(false);
      expect(isValidViewSlug("poulsbo/x")).toBe(false);
      expect(isValidViewSlug(123)).toBe(false);
      expect(isValidViewSlug(null)).toBe(false);
    });

    it("isBotUserAgent flags crawlers and missing/empty UA, allows real browsers", () => {
      expect(isBotUserAgent(null)).toBe(true);
      expect(isBotUserAgent("")).toBe(true);
      expect(isBotUserAgent("   ")).toBe(true);
      expect(isBotUserAgent("Googlebot/2.1")).toBe(true);
      expect(isBotUserAgent("curl/8.0")).toBe(true);
      expect(isBotUserAgent("python-requests/2.31")).toBe(true);
      expect(isBotUserAgent("facebookexternalhit/1.1")).toBe(true);
      expect(isBotUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15")).toBe(false);
    });
  });

  describe("POST /api/listings/view", () => {
    const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15";

    function req(body: unknown, headers: Record<string, string> = {}) {
      return new Request("https://grayyachts.com/api/listings/view", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": UA, ...headers },
        body: JSON.stringify(body),
      });
    }

    it("creates then increments a per-slug counter with last_view_at", async () => {
      const bucket = makeMemoryBucket();
      getBucketMock.mockResolvedValue(bucket);

      const first = await postView(req({ slug: "poulsbo" }));
      expect(first.status).toBe(204);
      expect(first.headers.get("set-cookie")).toBeNull();

      const afterFirst = bucket.store.get("metrics/views/poulsbo.json");
      expect(afterFirst).toBeDefined();
      const firstRecord = JSON.parse(new TextDecoder().decode(afterFirst!.bytes));
      expect(firstRecord).toMatchObject({ slug: "poulsbo", views: 1 });
      expect(typeof firstRecord.last_view_at).toBe("string");

      const second = await postView(req({ slug: "poulsbo" }));
      expect(second.status).toBe(204);
      const afterSecond = bucket.store.get("metrics/views/poulsbo.json");
      const secondRecord = JSON.parse(new TextDecoder().decode(afterSecond!.bytes));
      expect(secondRecord.views).toBe(2);
    });

    it("rejects invalid slug formats with 400 and writes nothing", async () => {
      const bucket = makeMemoryBucket();
      getBucketMock.mockResolvedValue(bucket);

      const res = await postView(req({ slug: "Not Valid!" }));
      expect(res.status).toBe(400);
      const json = (await res.json()) as { ok: boolean };
      expect(json.ok).toBe(false);
      expect(bucket.store.size).toBe(0);
    });

    it("rejects an unknown slug with 404 and writes nothing", async () => {
      const bucket = makeMemoryBucket();
      getBucketMock.mockResolvedValue(bucket);

      const res = await postView(req({ slug: "not-a-real-listing" }));
      expect(res.status).toBe(404);
      const json = (await res.json()) as { ok: boolean };
      expect(json.ok).toBe(false);
      expect(bucket.store.size).toBe(0);
    });

    it("204s and writes nothing for a bot user agent", async () => {
      const bucket = makeMemoryBucket();
      getBucketMock.mockResolvedValue(bucket);

      const res = await postView(req({ slug: "poulsbo" }, { "User-Agent": "Googlebot/2.1" }));
      expect(res.status).toBe(204);
      expect(bucket.store.size).toBe(0);
    });

    it("204s and writes nothing when the User-Agent header is missing", async () => {
      const bucket = makeMemoryBucket();
      getBucketMock.mockResolvedValue(bucket);

      const res = await postView(
        new Request("https://grayyachts.com/api/listings/view", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug: "poulsbo" }),
        })
      );
      expect(res.status).toBe(204);
      expect(bucket.store.size).toBe(0);
    });

    it("rejects a cross-origin Origin header with 403 and writes nothing", async () => {
      const bucket = makeMemoryBucket();
      getBucketMock.mockResolvedValue(bucket);

      const res = await postView(req({ slug: "poulsbo" }, { Origin: "https://evil.example.com" }));
      expect(res.status).toBe(403);
      expect(bucket.store.size).toBe(0);
    });

    it("allows a same-origin Origin header", async () => {
      const bucket = makeMemoryBucket();
      getBucketMock.mockResolvedValue(bucket);

      const res = await postView(req({ slug: "poulsbo" }, { Origin: "https://grayyachts.com" }));
      expect(res.status).toBe(204);
      expect(bucket.store.size).toBe(1);
    });

    it("fails soft with 202 when R2 errors, never throwing a 500", async () => {
      const bucket = makeMemoryBucket();
      bucket.get = vi.fn().mockRejectedValue(new Error("R2 unavailable"));
      getBucketMock.mockResolvedValue(bucket);

      const res = await postView(req({ slug: "poulsbo" }));
      expect(res.status).toBe(202);
      const json = (await res.json()) as { ok: boolean };
      expect(json.ok).toBe(false);
    });

    it("fails soft with 202 when the fleet lookup throws, writing nothing", async () => {
      const bucket = makeMemoryBucket();
      getBucketMock.mockResolvedValue(bucket);
      getLiveFleetMock.mockRejectedValue(new Error("fleet unavailable"));

      const res = await postView(req({ slug: "poulsbo" }));
      expect(res.status).toBe(202);
      expect(bucket.store.size).toBe(0);
    });
  });

  describe("GET /api/listings/photos/[...key] blocks the metrics/ prefix", () => {
    it("rejects metrics/views keys (lowercase and uppercase) without calling bucket.get", async () => {
      const bucket = makeMemoryBucket();
      const getSpy = vi.spyOn(bucket, "get");
      getBucketMock.mockResolvedValue(bucket);

      const lower = await getPhoto(new Request("https://grayyachts.com/api/listings/photos/metrics/views/poulsbo.json"), {
        params: Promise.resolve({ key: ["metrics", "views", "poulsbo.json"] }),
      });
      expect(lower.status).toBe(400);

      const upper = await getPhoto(new Request("https://grayyachts.com/api/listings/photos/Metrics/views/poulsbo.json"), {
        params: Promise.resolve({ key: ["Metrics", "views", "poulsbo.json"] }),
      });
      expect(upper.status).toBe(400);

      expect(getSpy).not.toHaveBeenCalled();
    });

    it("still blocks inquiries/ and still serves normal photos", async () => {
      const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      const bucket = makeMemoryBucket({
        "listings/poulsbo/hero.jpg": { bytes: jpgBytes, contentType: "image/jpeg" },
        "inquiries/2026-12-18-1.json": { bytes: jsonBytes({ name: "Test" }), contentType: "application/json" },
      });
      getBucketMock.mockResolvedValue(bucket);

      const blocked = await getPhoto(new Request("https://grayyachts.com/api/listings/photos/inquiries/2026-12-18-1.json"), {
        params: Promise.resolve({ key: ["inquiries", "2026-12-18-1.json"] }),
      });
      expect(blocked.status).toBe(400);

      const ok = await getPhoto(new Request("https://grayyachts.com/api/listings/photos/listings/poulsbo/hero.jpg"), {
        params: Promise.resolve({ key: ["listings", "poulsbo", "hero.jpg"] }),
      });
      expect(ok.status).toBe(200);
    });
  });

  describe("GET /api/internal/listing-metrics merges inquiries + views", () => {
    it("merges per-slug views into by_slug while keeping existing fields backward compatible", async () => {
      const fleet: Vessel[] = [
        ...FLEET,
        {
          name: "M/V Second Boat",
          slug: "second-boat",
          year: 2020,
          make: "Test Builder",
          length: "30'",
          location: "Seattle, WA",
          price: "$100,000",
          image: "/api/listings/photos/listings/second-boat/hero.jpg",
          gallery: [],
        },
      ];
      getLiveFleetMock.mockResolvedValue(fleet);

      const bucket = makeMemoryBucket({
        "inquiries/2026-12-17T10:00:00Z-a.json": {
          bytes: jsonBytes({
            id: "a",
            received_at: "2026-12-17T10:00:00Z",
            name: "Synthetic Buyer",
            email: "buyer@example.com",
            vessel: "poulsbo",
            message: "Interested.",
          }),
          contentType: "application/json",
        },
        "metrics/views/poulsbo.json": {
          bytes: jsonBytes({ slug: "poulsbo", views: 42, last_view_at: "2026-12-18T01:00:00Z" }),
          contentType: "application/json",
        },
        "metrics/views/second-boat.json": {
          bytes: jsonBytes({ slug: "second-boat", views: 7, last_view_at: "2026-12-18T02:00:00Z" }),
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
      expect(raw).not.toContain("buyer@example.com");
      expect(raw).not.toContain("Synthetic Buyer");

      const payload = JSON.parse(raw) as {
        ok: boolean;
        total_inquiries: number;
        matched_inquiries: number;
        unmatched_inquiries: number;
        total_views: number | null;
        by_slug: Record<string, { inquiries: number; last_inquiry_at: string | null; views: number | null; last_view_at: string | null }>;
      };

      // Backward-compatible fields unchanged.
      expect(payload.ok).toBe(true);
      expect(payload.total_inquiries).toBe(1);
      expect(payload.matched_inquiries).toBe(1);
      expect(payload.unmatched_inquiries).toBe(0);

      // Slug with both inquiries and views.
      expect(payload.by_slug["poulsbo"]).toEqual({
        inquiries: 1,
        last_inquiry_at: "2026-12-17T10:00:00Z",
        views: 42,
        last_view_at: "2026-12-18T01:00:00Z",
      });

      // Slug with views but no inquiries: inquiries defaults to 0, never fabricated otherwise.
      expect(payload.by_slug["second-boat"]).toEqual({
        inquiries: 0,
        last_inquiry_at: null,
        views: 7,
        last_view_at: "2026-12-18T02:00:00Z",
      });

      expect(payload.total_views).toBe(49);
    });

    it("gives views: null, last_view_at: null for a slug with inquiries but no view counter file", async () => {
      getLiveFleetMock.mockResolvedValue(FLEET);
      const bucket = makeMemoryBucket({
        "inquiries/2026-12-17T10:00:00Z-a.json": {
          bytes: jsonBytes({ id: "a", received_at: "2026-12-17T10:00:00Z", vessel: "poulsbo" }),
          contentType: "application/json",
        },
      });
      getBucketMock.mockResolvedValue(bucket);

      const res = await getListingMetrics(
        new Request("https://grayyachts.com/api/internal/listing-metrics", {
          headers: { Authorization: "Bearer test-sync-secret-123" },
        })
      );
      const payload = (await res.json()) as {
        total_views: number | null;
        by_slug: Record<string, { views: number | null; last_view_at: string | null }>;
      };
      expect(payload.by_slug["poulsbo"].views).toBeNull();
      expect(payload.by_slug["poulsbo"].last_view_at).toBeNull();
      expect(payload.total_views).toBe(0);
    });

    it("still requires auth (401 without a valid secret)", async () => {
      const res = await getListingMetrics(new Request("https://grayyachts.com/api/internal/listing-metrics"));
      expect(res.status).toBe(401);
    });
  });
});
