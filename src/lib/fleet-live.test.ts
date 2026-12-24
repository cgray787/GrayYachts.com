import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  formatPriceUsd,
  formatLengthFt,
  resolveInventoryPhotoUrl,
  mapInventoryRowToVessel,
  mergeFleet,
  getLiveFleet,
  type GyInventoryRow,
  type GyInventoryPhotoRow,
} from "@/lib/fleet-live";
import { allVessels, heroSlides, vessels as staticVessels, type Vessel } from "@/lib/fleet";
import ListingPage from "@/app/(marketing)/fleet/[slug]/page";
import BrochurePage from "@/app/listings/[slug]/brochure/page";
import { GET as brochureManifest } from "@/app/listings/brochure-manifest/route";

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: vi.fn(async () => ({ env: {} })),
}));

const SYNTHETIC_STATIC: Vessel[] = [
  {
    name: "M/Y Cascade Dawn",
    slug: "cascade-dawn",
    year: 2018,
    make: "Nordic Tugs 42",
    length: "42'",
    location: "Anacortes, WA",
    price: "$685,000",
    image: "/listings/cascade-dawn/hero.jpg",
    href: "/listings/cascade-dawn.pdf",
    tour3DUrl: "https://grayyachts.media/360tour/cascade-dawn",
    videoUrl: "/listings/cascade-dawn/walkthrough.mp4",
    gallery: [
      { src: "/listings/cascade-dawn/hero.jpg", caption: "Dockside" },
      { src: "/listings/cascade-dawn/i1.jpg", caption: "Salon", interior: true },
    ],
    badge: "NEW LISTING",
  },
  {
    name: "S/Y Olympic Mist",
    slug: "olympic-mist",
    year: 2005,
    make: "Catalina 380",
    length: "38'",
    location: "Seattle, WA",
    price: "$129,000",
    image: "/listings/olympic-mist/hero.jpg",
    gallery: [{ src: "/listings/olympic-mist/hero.jpg", caption: "Berth" }],
  },
];

describe("fleet-live formatting & photo resolution", () => {
  it("formats USD prices and handles missing/zero prices", () => {
    expect(formatPriceUsd(249000)).toBe("$249,000");
    expect(formatPriceUsd(1250000.4)).toBe("$1,250,000");
    expect(formatPriceUsd(null)).toBe("Price on Application");
    expect(formatPriceUsd(0)).toBe("Price on Application");
  });

  it("formats length in feet cleanly", () => {
    expect(formatLengthFt(42)).toBe("42'");
    expect(formatLengthFt(35.5)).toBe("35.5'");
    expect(formatLengthFt(null)).toBe("TBD");
  });

  it("resolves absolute URL, relative URL, or r2_key fallback", () => {
    expect(
      resolveInventoryPhotoUrl({ url: "https://grayyachts.com/api/listings/photos/listings/test/a.jpg", r2_key: null })
    ).toBe("https://grayyachts.com/api/listings/photos/listings/test/a.jpg");
    expect(
      resolveInventoryPhotoUrl({ url: null, r2_key: "listings/test-boat/hero.webp" })
    ).toBe("/api/listings/photos/listings/test-boat/hero.webp");
    expect(
      resolveInventoryPhotoUrl({ url: null, r2_key: "inquiries/secret.json" })
    ).toBeNull();
    expect(
      resolveInventoryPhotoUrl({ url: null, r2_key: "../escape.jpg" })
    ).toBeNull();
  });
});

describe("mergeFleet", () => {
  it("overrides mutable fields on matching static slug while preserving PDFs, 3D tour, and video", () => {
    const liveRows: GyInventoryRow[] = [
      {
        id: "inv-1",
        slug: "cascade-dawn",
        title: "2018 Nordic Tugs 42",
        year: 2018,
        make: "Nordic Tugs",
        model: "42",
        vessel_name: "M/Y Cascade Dawn",
        length_ft: 42,
        location: "Bellingham, WA",
        price_usd: 649000,
        engines: "Cummins QSB 6.7 480hp",
        description: "Updated price and fresh bottom paint in Bellingham.",
        status: "pending",
        auto_publish_web: true,
        web_published_at: "2026-12-18T01:00:00Z",
      },
    ];
    const photos: GyInventoryPhotoRow[] = [
      {
        id: "p-2",
        inventory_id: "inv-1",
        r2_key: "listings/cascade-dawn/deck.jpg",
        sort_order: 2,
        is_hero: false,
      },
      {
        id: "p-1",
        inventory_id: "inv-1",
        url: "https://grayyachts.com/api/listings/photos/listings/cascade-dawn/new-hero.jpg",
        sort_order: 5,
        is_hero: true,
      },
    ];

    const merged = mergeFleet(SYNTHETIC_STATIC, liveRows, photos);
    expect(merged).toHaveLength(2);
    const updated = merged.find((v) => v.slug === "cascade-dawn")!;
    expect(updated.price).toBe("$649,000");
    expect(updated.location).toBe("Bellingham, WA");
    expect(updated.badge).toBe("SALE PENDING");
    expect(updated.description).toContain("fresh bottom paint");
    expect(updated.engines).toBe("Cummins QSB 6.7 480hp");
    // Preserved static rich fields
    expect(updated.href).toBe("/listings/cascade-dawn.pdf");
    expect(updated.tour3DUrl).toBe("https://grayyachts.media/360tour/cascade-dawn");
    expect(updated.videoUrl).toBe("/listings/cascade-dawn/walkthrough.mp4");
    // Hero sorted first despite higher sort_order
    expect(updated.image).toBe("https://grayyachts.com/api/listings/photos/listings/cascade-dawn/new-hero.jpg");
    expect(updated.gallery).toHaveLength(2);
    expect(updated.gallery[1].src).toBe("/api/listings/photos/listings/cascade-dawn/deck.jpg");
  });

  it("prepends brand-new Command Center uploaded boats and ignores draft/sold/unpublished rows", () => {
    const liveRows: GyInventoryRow[] = [
      {
        id: "inv-new",
        slug: "2021-ranger-tugs-r29-synthetic",
        title: "2021 Ranger Tugs R-29 CB",
        year: 2021,
        make: "Ranger Tugs",
        model: "R-29 CB",
        vessel_name: "M/V Salish Star",
        length_ft: 29,
        location: "Gig Harbor, WA",
        price_usd: 265000,
        engines: "Volvo Penta D4 300hp",
        description: "Turnkey PNW cruiser uploaded directly from Command Center.",
        status: "active",
        auto_publish_web: true,
        web_published_at: "2026-12-18T05:00:00Z",
      },
      {
        id: "inv-draft",
        slug: "draft-boat",
        title: "Draft Boat",
        status: "draft",
        auto_publish_web: true,
      },
      {
        id: "inv-sold",
        slug: "sold-boat",
        title: "Sold Boat",
        status: "sold",
        auto_publish_web: true,
      },
      {
        id: "inv-unpub",
        slug: "unpub-boat",
        title: "Unpublished Boat",
        status: "active",
        auto_publish_web: false,
      },
    ];
    const photos: GyInventoryPhotoRow[] = [
      {
        id: "ph-new-1",
        inventory_id: "inv-new",
        r2_key: "listings/2021-ranger-tugs-r29-synthetic/hero.jpg",
        sort_order: 0,
        is_hero: true,
      },
    ];

    const merged = mergeFleet(SYNTHETIC_STATIC, liveRows, photos);
    expect(merged).toHaveLength(3);
    expect(merged[0].slug).toBe("2021-ranger-tugs-r29-synthetic");
    expect(merged[0].name).toBe("M/V Salish Star");
    expect(merged[0].make).toBe("Ranger Tugs R-29 CB");
    expect(merged[0].price).toBe("$265,000");
    expect(merged[0].length).toBe("29'");
    expect(merged[0].badge).toBe("NEW LISTING");
    expect(merged[0].image).toBe("/api/listings/photos/listings/2021-ranger-tugs-r29-synthetic/hero.jpg");
    expect(merged.some((v) => v.slug === "draft-boat")).toBe(false);
    expect(merged.some((v) => v.slug === "sold-boat")).toBe(false);
    expect(merged.some((v) => v.slug === "unpub-boat")).toBe(false);
  });

  it("maps a brand-new row with no photos without crashing", () => {
    const row: GyInventoryRow = {
      id: "inv-nophoto",
      slug: "no-photo-boat",
      year: 2015,
      make: "Bayliner",
      model: "Ciera 8",
      status: "active",
      auto_publish_web: true,
    };
    const vessel = mapInventoryRowToVessel(row, []);
    expect(vessel.slug).toBe("no-photo-boat");
    expect(vessel.image).toBe("/icon.png");
    expect(vessel.gallery).toEqual([]);
    expect(vessel.price).toBe("Price on Application");
  });
});

describe("getLiveFleet fail-soft behavior", () => {
  const origUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  beforeEach(() => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  afterEach(() => {
    if (origUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = origUrl;
    else delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
    else delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  });

  it("falls back cleanly to static fleet when SUPABASE_SERVICE_ROLE_KEY is missing", async () => {
    const fleet = await getLiveFleet();
    expect(fleet.length).toBe(staticVessels.length);
    expect(fleet[0].slug).toBe(staticVessels[0].slug);
  });
});

describe("hidden boats", () => {
  const liveRow = (slug: string): GyInventoryRow => ({
    id: `inv-${slug}`,
    slug,
    status: "active",
    auto_publish_web: true,
  });

  it("keeps Dub Sea in the data, hides it, and leaves every other boat as it was", () => {
    expect(allVessels.some((v) => v.slug === "dub-sea")).toBe(true);
    expect(staticVessels).toEqual(allVessels.filter((v) => v.slug !== "dub-sea"));
    expect(heroSlides.map((s) => s.vessel.slug)).toEqual(staticVessels.map((v) => v.slug));
  });

  it("drops a live row for a hidden boat in any letter case", () => {
    const merged = mergeFleet(staticVessels, [liveRow("dub-sea"), liveRow(" Dub-Sea "), liveRow("new-boat")], []);
    expect(merged.map((v) => v.slug)).toEqual(["new-boat", ...staticVessels.map((v) => v.slug)]);
  });

  it("answers 404 on the listing and brochure pages and leaves it out of the brochure manifest", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const params = Promise.resolve({ slug: "dub-sea" });
    await expect(ListingPage({ params })).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    await expect(BrochurePage({ params })).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    vi.unstubAllEnvs();
    const { slugs } = await brochureManifest().json();
    expect(slugs).toContain("poulsbo");
    expect(slugs).not.toContain("dub-sea");
  });
});
