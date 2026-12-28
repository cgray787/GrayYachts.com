import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  formatPriceUsd,
  formatLengthFt,
  resolveInventoryPhotoUrl,
  mapInventoryRowToVessel,
  mergeFleet,
  getLiveFleet,
  LIVE_FLEET_TIMEOUT_MS,
  type GyInventoryRow,
  type GyInventoryPhotoRow,
} from "@/lib/fleet-live";
import { allVessels, heroSlides, vessels as staticVessels, type Vessel } from "@/lib/fleet";
import { getCloudflareContext } from "@opennextjs/cloudflare";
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

describe("getLiveFleet time limit", () => {
  const table = (input: Parameters<typeof fetch>[0]) =>
    new URL(input instanceof Request ? input.url : String(input)).pathname.split("/").pop();
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const untilAborted = (signal?: AbortSignal | null) =>
    new Promise<Response>((_, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });

  const target = staticVessels[0];
  const rows: GyInventoryRow[] = [
    { id: "inv-1", slug: target.slug!, price_usd: 123456, status: "pending", auto_publish_web: true },
    { id: "inv-2", slug: "brand-new", title: "Brand New", status: "active", auto_publish_web: true },
    { id: "inv-3", slug: "dub-sea", status: "active", auto_publish_web: true },
    { id: "inv-4", slug: "cobalt-293", status: "active", auto_publish_web: true },
  ];
  const photos: GyInventoryPhotoRow[] = [
    { id: "p2", inventory_id: "inv-1", url: "https://cdn.example.com/2.jpg", sort_order: 2 },
    { id: "p1", inventory_id: "inv-1", url: "https://cdn.example.com/1.jpg", sort_order: 1, is_hero: true },
    { id: "p3", inventory_id: "inv-2", r2_key: "brand-new/1.jpg", sort_order: 1 },
  ];

  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-key");
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.mocked(console.warn).mockRestore();
  });

  /** Checks the load is still waiting just before the limit and settled at it. */
  async function fleetAtDeadline(): Promise<Vessel[]> {
    let settled: Vessel[] | undefined;
    void getLiveFleet().then((fleet) => {
      settled = fleet;
    });
    await vi.advanceTimersByTimeAsync(LIVE_FLEET_TIMEOUT_MS - 1);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBeDefined();
    return settled!;
  }

  function expectBuiltInList(fleet: Vessel[]) {
    expect(fleet).toEqual(staticVessels);
    const slugs = fleet.map((v) => v.slug);
    expect(slugs).not.toContain("dub-sea");
    expect(slugs).not.toContain("cobalt-293");
  }

  it("keeps the limit between 2 and 3 seconds", () => {
    expect(LIVE_FLEET_TIMEOUT_MS).toBeGreaterThanOrEqual(2000);
    expect(LIVE_FLEET_TIMEOUT_MS).toBeLessThanOrEqual(3000);
  });

  it("returns the built-in list when the database never answers, even to an abort", async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    expectBuiltInList(await fleetAtDeadline());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("aborts the hung request at the limit and starts no further query", async () => {
    fetchMock.mockImplementation((_input, init) => untilAborted(init?.signal));
    expectBuiltInList(await fleetAtDeadline());
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("shares one limit across both queries", async () => {
    fetchMock.mockImplementation((input, init) =>
      table(input) === "gy_inventory"
        ? new Promise((resolve) => setTimeout(() => resolve(json(rows)), LIVE_FLEET_TIMEOUT_MS - 500))
        : untilAborted(init?.signal)
    );
    expectBuiltInList(await fleetAtDeadline());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("counts a hanging config lookup against the same limit", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.mocked(getCloudflareContext).mockImplementationOnce((() => new Promise(() => {})) as never);
    expectBuiltInList(await fleetAtDeadline());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back at once on a database error", async () => {
    fetchMock.mockImplementation(async () => json({ message: "boom" }, 500));
    expectBuiltInList(await getLiveFleet());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns the same merged result as before when the database is healthy", async () => {
    fetchMock.mockImplementation(async (input) => json(table(input) === "gy_inventory" ? rows : photos));
    const fleet = await getLiveFleet();

    expect(fleet).toEqual(mergeFleet(staticVessels, rows, photos));
    expect(fleet.map((v) => v.slug)).toEqual(["brand-new", ...staticVessels.map((v) => v.slug)]);
    expect(fleet[0].image).toBe("/api/listings/photos/brand-new/1.jpg");
    expect(fleet[1]).toMatchObject({ price: "$123,456", badge: "SALE PENDING", image: "https://cdn.example.com/1.jpg" });
    expect(fleet[1].gallery.map((p) => p.src)).toEqual(["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.jpg"]);
    expect(fetchMock.mock.calls.map(([input]) => table(input))).toEqual(["gy_inventory", "gy_inventory_photos"]);
    expect(vi.getTimerCount()).toBe(0);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("keeps the live rows when only the photo query errors", async () => {
    fetchMock.mockImplementation(async (input) =>
      table(input) === "gy_inventory" ? json(rows) : json({ message: "boom" }, 500)
    );
    expect(await getLiveFleet()).toEqual(mergeFleet(staticVessels, rows, []));
  });

  describe("through the Website DB binding", () => {
    const vpcFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    const healthy = async (url: string) => json(table(url) === "gy_inventory" ? rows : photos);

    beforeEach(() => {
      vpcFetch.mockReset();
      vi.mocked(getCloudflareContext).mockResolvedValue({
        env: { WEBSITE_DB_VPC: { fetch: vpcFetch }, WEBSITE_DB_JWT: "website-jwt" },
      } as never);
    });

    afterEach(() => {
      vi.mocked(getCloudflareContext).mockResolvedValue({ env: {} } as never);
    });

    it("merges its rows, keeps hidden boats hidden and never calls Supabase", async () => {
      vpcFetch.mockImplementation(healthy);
      const fleet = await getLiveFleet();

      expect(fleet).toEqual(mergeFleet(staticVessels, rows, photos));
      expect(fleet.map((v) => v.slug)).toEqual(["brand-new", ...staticVessels.map((v) => v.slug)]);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(console.warn).not.toHaveBeenCalled();
    });

    it("sends the same filters, columns and order as the Supabase queries", async () => {
      const queries = (calls: unknown[][]) =>
        calls.map(([url]) => {
          const { pathname, searchParams } = new URL(String(url));
          return { pathname, params: Object.fromEntries(searchParams) };
        });
      vpcFetch.mockImplementation(healthy);
      await getLiveFleet();

      vi.mocked(getCloudflareContext).mockResolvedValue({ env: {} } as never);
      fetchMock.mockImplementation(async (input) => healthy(String(input)));
      await getLiveFleet();

      const website = queries(vpcFetch.mock.calls);
      const supabase = queries(fetchMock.mock.calls);
      expect(website.map((q) => q.pathname)).toEqual(["/gy_inventory", "/gy_inventory_photos"]);
      expect(website.map((q) => q.params)).toEqual(supabase.map((q) => q.params));
      expect(website[0].params).toMatchObject({ auto_publish_web: "eq.true", status: "in.(active,pending)" });
      expect(website[1].params.inventory_id).toBe("in.(inv-1,inv-2,inv-3,inv-4)");
    });

    it("aborts a hung request at the limit and starts no further query", async () => {
      vpcFetch.mockImplementation((_url, init) => untilAborted(init?.signal));
      expectBuiltInList(await fleetAtDeadline());
      expect(vpcFetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(vpcFetch).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(console.warn).toHaveBeenCalledTimes(1);
    });

    it("shares one limit across both queries", async () => {
      vpcFetch.mockImplementation((url, init) =>
        table(url) === "gy_inventory"
          ? new Promise((resolve) => setTimeout(() => resolve(json(rows)), LIVE_FLEET_TIMEOUT_MS - 500))
          : untilAborted(init?.signal)
      );
      expectBuiltInList(await fleetAtDeadline());
      expect(vpcFetch).toHaveBeenCalledTimes(2);
    });

    it.each([
      ["an error status", async () => json({ message: "denied" }, 403)],
      ["a network failure", async () => { throw new Error("connection refused"); }],
      ["a body that is not a list", async () => json({ message: "odd" })],
      ["an empty table", async () => json([])],
    ])("uses the built-in list on %s, without trying Supabase", async (_name, answer: () => Promise<Response>) => {
      vpcFetch.mockImplementation(answer);
      expectBuiltInList(await getLiveFleet());
      expect(fetchMock).not.toHaveBeenCalled();
      expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("website-jwt");
    });

    it("keeps the live rows when only the photo query fails", async () => {
      vpcFetch.mockImplementation(async (url) => {
        if (table(url) === "gy_inventory") return json(rows);
        throw new Error("connection reset");
      });
      expect(await getLiveFleet()).toEqual(mergeFleet(staticVessels, rows, []));
    });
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
