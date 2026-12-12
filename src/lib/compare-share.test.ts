import { describe, expect, it } from "vitest";
import { isSameListing, listingFromScrapeResult, type ScrapeResult } from "./yacht-catalog";
import { ownFleetSlug } from "./scrape-own-fleet";
import { isPublishedFleetSlug, listingFromFleetSlug } from "./compare-fleet";
import {
  IMPORTED_LISTING_SHARE_NOTE,
  buildCompareShareLink,
  fleetSlugFromListingUrl,
  mergePreloadedFleet,
  parseCompareShareSearch,
  planSharePreload,
} from "./compare-share";

const known = (slug: string) => slug === "journey" || slug === "blue-pearl";

describe("fleetSlugFromListingUrl", () => {
  it("matches ownFleetSlug on the hosts and paths the fleet page serves", () => {
    const samples = [
      "https://grayyachts.com/fleet/journey",
      "https://www.grayyachts.com/fleet/blue-pearl/",
      "https://grayyachts.com/fleet/Poulsbo",
      "https://grayyachts.com/fleet",
      "https://grayyachts.com/",
      "https://www.yachtworld.com/yacht/2022-benetti",
      "https://grayyachts.com.evil.test/fleet/journey",
      "not a url",
    ];
    for (const url of samples) {
      expect(fleetSlugFromListingUrl(url)).toBe(ownFleetSlug(url));
    }
  });
});

describe("buildCompareShareLink", () => {
  it("builds an absolute fleet comparison and a scheme-less toast label", () => {
    const link = buildCompareShareLink(
      "https://grayyachts.com",
      {
        a: { url: "https://grayyachts.com/fleet/journey" },
        b: { url: "https://www.grayyachts.com/fleet/blue-pearl/" },
      },
      known,
    );
    expect(link.path).toBe("/compare?a=journey&b=blue-pearl");
    expect(link.href).toBe("https://grayyachts.com/compare?a=journey&b=blue-pearl");
    expect(link.label).toBe("grayyachts.com/compare?a=journey&b=blue-pearl");
    expect(link.note).toBeNull();
    expect(link.omittedSlots).toEqual([]);
  });

  it("shares a link import by the canonical listing URL the scrape GET reloads", () => {
    const link = buildCompareShareLink(
      "https://grayyachts.com/",
      {
        a: { url: "https://grayyachts.com/fleet/journey" },
        b: { url: "https://www.yachtworld.com/yacht/2022-benetti-8267590/" },
      },
      known,
    );
    const listing = "https://yachtworld.com/yacht/2022-benetti-8267590";
    expect(link.path).toBe(`/compare?a=journey&b=${encodeURIComponent(listing)}`);
    expect(link.omittedSlots).toEqual([]);
    expect(link.note).toBeNull();
    const plan = planSharePreload(parseCompareShareSearch(link.path), known);
    expect(plan.loads).toEqual([
      { slot: "a", kind: "fleet", slug: "journey" },
      { slot: "b", kind: "listing", url: listing },
    ]);
  });

  it("uses a capture id only when the listing already has one", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const withId = buildCompareShareLink(
      "http://localhost:3000",
      {
        a: { url: "https://www.yachtworld.com/yacht/1", savedImportId: id.toUpperCase() },
        b: { url: "https://www.boattrader.com/boat/2", savedImportId: "not-a-uuid" },
      },
      known,
    );
    expect(withId.path).toBe(`/compare?a=${id}&b=${encodeURIComponent("https://boattrader.com/boat/2")}`);
    expect(withId.omittedSlots).toEqual([]);
    expect(withId.label).toBe(`localhost:3000/compare?a=${id}&b=${encodeURIComponent("https://boattrader.com/boat/2")}`);
  });

  it("shares an imported boat by the capture id stored on the yacht", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const scrape: ScrapeResult = {
      name: "Imported", builder: "Builder", model: null, type: "Yacht", year: 2020,
      price: "$10", priceNum: 10, lengthFt: 40, lengthM: null, beamFt: null, beamM: null,
      maxSpeed: null, cabins: null, guests: null, range: null, engine: null, engineHours: null,
      location: "Seattle", imageUrl: "/api/yacht-image?id=abc", source: "Screenshots",
      url: "https://www.yachtworld.com/yacht/1", savedImportId: id,
    };
    const yacht = listingFromScrapeResult(scrape, scrape.url);
    const link = buildCompareShareLink(
      "https://grayyachts.com",
      {
        a: { url: yacht.url, savedImportId: yacht.savedImportId },
        b: { url: "https://grayyachts.com/fleet/journey" },
      },
      (slug) => slug === "journey",
    );
    expect(yacht.savedImportId).toBe(id);
    expect(link.path).toBe(`/compare?a=${id}&b=journey`);
    expect(link.note).toBeNull();
    const plan = planSharePreload(parseCompareShareSearch(link.path), (slug) => slug === "journey");
    expect(plan.loads).toEqual([
      { slot: "a", kind: "import", id },
      { slot: "b", kind: "fleet", slug: "journey" },
    ]);
  });

  it("shares two link imports by their canonical URLs", () => {
    const link = buildCompareShareLink(
      "https://grayyachts.com",
      {
        a: { url: "https://www.yachtworld.com/yacht/1" },
        b: { url: "https://www.boattrader.com/boat/2" },
      },
      known,
    );
    expect(link.omittedSlots).toEqual([]);
    expect(link.note).toBeNull();
    expect(link.path).toContain("yachtworld.com");
    expect(link.path).toContain("boattrader.com");
  });

  it("still omits a listing that is not a public https URL", () => {
    const link = buildCompareShareLink(
      "https://grayyachts.com",
      {
        a: { url: "http://www.yachtworld.com/yacht/1" },
        b: { url: "https://127.0.0.1/secret" },
      },
      known,
    );
    expect(link.path).toBe("/compare");
    expect(link.omittedSlots).toEqual(["a", "b"]);
    expect(link.note).toBe(IMPORTED_LISTING_SHARE_NOTE);
  });
});

describe("parseCompareShareSearch and planSharePreload", () => {
  it("round-trips a two-boat fleet link into two preload loads", () => {
    const link = buildCompareShareLink(
      "https://grayyachts.com",
      {
        a: { url: "https://grayyachts.com/fleet/journey" },
        b: { url: "https://grayyachts.com/fleet/blue-pearl" },
      },
      known,
    );
    const parsed = parseCompareShareSearch(link.href);
    expect(parsed).toEqual({ a: "journey", b: "blue-pearl" });
    expect(planSharePreload(parsed, known).loads).toEqual([
      { slot: "a", kind: "fleet", slug: "journey" },
      { slot: "b", kind: "fleet", slug: "blue-pearl" },
    ]);
  });

  it("trims tokens and ignores blanks", () => {
    expect(parseCompareShareSearch("?a=%20journey%20&b=")).toEqual({ a: "journey", b: null });
    const plan = planSharePreload({ a: "  journey  ", b: "   " }, known);
    expect(plan.loads).toEqual([{ slot: "a", kind: "fleet", slug: "journey" }]);
    expect(plan.ignored).toEqual([]);
    expect(plan.collapsedDuplicate).toBe(false);
  });

  it("ignores an unknown slug and still loads the valid one", () => {
    const plan = planSharePreload({ a: "not-a-boat", b: "blue-pearl" }, known);
    expect(plan.ignored).toEqual(["not-a-boat"]);
    expect(plan.loads).toEqual([{ slot: "b", kind: "fleet", slug: "blue-pearl" }]);
    expect(plan.collapsedDuplicate).toBe(false);
  });

  it("loads a==b once, into the left slot", () => {
    const plan = planSharePreload({ a: "journey", b: "journey" }, known);
    expect(plan.collapsedDuplicate).toBe(true);
    expect(plan.loads).toEqual([{ slot: "a", kind: "fleet", slug: "journey" }]);
  });

  it("treats a real capture id as an import and a lookalike as ignored", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const plan = planSharePreload({ a: id, b: "11111111-1111-4111-7111-111111111111" }, known);
    expect(plan.loads).toEqual([{ slot: "a", kind: "import", id }]);
    expect(plan.ignored).toEqual(["11111111-1111-4111-7111-111111111111"]);
  });

  it("collapses two copies of the same capture id into one load", () => {
    const id = "11111111-1111-4111-a111-111111111111";
    const plan = planSharePreload({ a: id, b: id.toUpperCase() }, known);
    expect(plan.collapsedDuplicate).toBe(true);
    expect(plan.loads).toHaveLength(1);
    expect(plan.loads[0]).toEqual({ slot: "a", kind: "import", id });
  });
});

describe("mergePreloadedFleet", () => {
  it("adds both fleet boats and reuses a boat already in the catalog", () => {
    const plan = planSharePreload({ a: "journey", b: "blue-pearl" }, isPublishedFleetSlug);
    const existing = listingFromFleetSlug("journey");
    expect(existing).not.toBeNull();
    const merged = mergePreloadedFleet({
      catalog: [{ id: "saved-journey", url: existing!.url, name: "kept" }],
      leftId: "",
      rightId: "",
      plan,
      resolveFleet: (slug) => {
        const listing = listingFromFleetSlug(slug);
        return listing ? { id: listing.id, url: listing.url, name: listing.name } : null;
      },
      sameUrl: isSameListing,
    });
    expect(merged.catalog).toHaveLength(2);
    expect(merged.catalog[0]).toMatchObject({ id: "saved-journey", name: "kept" });
    expect(merged.leftId).toBe("saved-journey");
    expect(merged.appliedLeft).toBe(true);
    expect(merged.appliedRight).toBe(true);
    expect(merged.catalog[1].url).toContain("/fleet/blue-pearl");
    expect(merged.rightId).toBe(merged.catalog[1].id);
  });

  it("loads a duplicated slug once and clears the other slot", () => {
    const plan = planSharePreload({ a: "journey", b: "journey" }, isPublishedFleetSlug);
    const merged = mergePreloadedFleet({
      catalog: [],
      leftId: "",
      rightId: "previous-right",
      plan,
      resolveFleet: (slug) => {
        const listing = listingFromFleetSlug(slug);
        return listing ? { id: listing.id, url: listing.url, name: listing.name } : null;
      },
      sameUrl: isSameListing,
    });
    expect(plan.loads).toHaveLength(1);
    expect(merged.catalog).toHaveLength(1);
    expect(merged.catalog[0].name).toBe("M/V Journey");
    expect(merged.leftId).toBe(merged.catalog[0].id);
    expect(merged.rightId).toBe("");
    expect(merged.appliedRight).toBe(true);
  });

  it("clears the other slot when it already holds the one boat the URL names", () => {
    const journey = listingFromFleetSlug("journey");
    expect(journey).not.toBeNull();
    const plan = planSharePreload({ a: null, b: "journey" }, isPublishedFleetSlug);
    const merged = mergePreloadedFleet({
      catalog: [{ id: "saved-journey", url: journey!.url }],
      leftId: "saved-journey",
      rightId: "",
      plan,
      resolveFleet: () => ({ id: "fresh", url: journey!.url }),
      sameUrl: isSameListing,
    });
    expect(merged.catalog).toHaveLength(1);
    expect(merged.rightId).toBe("saved-journey");
    expect(merged.leftId).toBe("");
    expect(merged.appliedLeft).toBe(true);
    expect(merged.appliedRight).toBe(true);
  });

  it("leaves the slots alone when a recognized slug cannot be resolved", () => {
    const plan = planSharePreload({ a: "journey", b: null }, () => true);
    const merged = mergePreloadedFleet({
      catalog: [],
      leftId: "stay",
      rightId: "stay-right",
      plan,
      resolveFleet: () => null,
      sameUrl: () => false,
    });
    expect(merged.leftId).toBe("stay");
    expect(merged.rightId).toBe("stay-right");
    expect(merged.catalog).toEqual([]);
    expect(merged.appliedLeft).toBe(false);
  });
});
