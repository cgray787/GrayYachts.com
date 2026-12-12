import { describe, it, expect, vi, afterEach } from "vitest";

import { BOAT_LIST_MESSAGE } from "./scrape-listing-evidence";
import {
  compareFieldWinner,
  comparePrice,
  directListingPhoto,
  displayYear,
  friendlyScrapeError,
  comparablePriceNum,
  displayPrice,
  isSameListing,
  LISTING_URL_TOO_LONG,
  listingFromScrapeResult,
  MAX_LISTING_URL_LENGTH,
  sanitizeJunkString,
  savedCaptureId,
  scrapeYachtFromUrl,
  slotAfterFailedImport,
  slotIdAfterImport,
  validateListingUrl,
  withSavedImportId,
  withoutDemoYachts,
  ScrapeError,
  SEED_YACHTS,
  type ScrapeResult,
} from "./yacht-catalog";

afterEach(() => {
  vi.unstubAllGlobals();
});

/* ------------------------------------------------------------------ */
/*  compareFieldWinner / comparePrice — C2                             */
/* ------------------------------------------------------------------ */

describe("compareFieldWinner", () => {
  it("picks the higher value by default", () => {
    expect(compareFieldWinner(10, 5)).toBe("a");
    expect(compareFieldWinner(5, 10)).toBe("b");
  });

  it("picks the lower value when lowerIsBetter", () => {
    expect(compareFieldWinner(100, 50, { lowerIsBetter: true })).toBe("b");
    expect(compareFieldWinner(50, 100, { lowerIsBetter: true })).toBe("a");
  });

  it("never lets a missing (0/N/A) value win or lose — the desktop-card bug", () => {
    // Old desktop logic: typeof 0 === "number" so a real value always "won"
    // against a missing one. An engine-hours 0 also incorrectly "won" as
    // the lowest. Both must now tie.
    expect(compareFieldWinner(0, 1200)).toBe("tie");
    expect(compareFieldWinner(1200, 0)).toBe("tie");
    expect(compareFieldWinner(0, 1200, { lowerIsBetter: true })).toBe("tie");
    expect(compareFieldWinner(0, 0)).toBe("tie");
  });

  it("ties when either side is estimated, regardless of the numbers", () => {
    expect(compareFieldWinner(50, 10, { mineEstimated: true })).toBe("tie");
    expect(compareFieldWinner(50, 10, { theirsEstimated: true })).toBe("tie");
    expect(compareFieldWinner(50, 10, { mineEstimated: true, theirsEstimated: true })).toBe("tie");
  });

  it("ties on an exact match", () => {
    expect(compareFieldWinner(42, 42)).toBe("tie");
  });

  it("agrees with the mobile table's old comparison for a same-direction case", () => {
    // Regression check: desktop cards and the mobile table used to run two
    // different comparator functions that could disagree. Both views now
    // call this one helper, so there is nothing left to disagree.
    expect(compareFieldWinner(16.5, 0)).toBe("tie"); // card used to show a winner here
  });
});

describe("comparePrice", () => {
  it("is tie when either price is missing (0 = 'price on request')", () => {
    expect(comparePrice(0, 500000)).toBe("tie");
    expect(comparePrice(500000, 0)).toBe("tie");
    expect(comparePrice(0, 0)).toBe("tie");
  });

  it("picks the cheaper boat relative to the first argument", () => {
    expect(comparePrice(100, 200)).toBe("a");
    expect(comparePrice(200, 100)).toBe("b");
  });

  it("a sold listing's price (0) never wins or loses — C6", () => {
    expect(comparePrice(0, 1_000_000)).toBe("tie");
  });
});

/* ------------------------------------------------------------------ */
/*  friendlyScrapeError — C4                                           */
/* ------------------------------------------------------------------ */

describe("friendlyScrapeError", () => {
  it("maps every contract error code to friendly, non-technical copy", () => {
    expect(friendlyScrapeError("blocked")).toBe("This site doesn't allow automatic import.");
    expect(friendlyScrapeError("expired")).toBe("This listing has expired or been removed.");
    expect(friendlyScrapeError("login_wall")).toBe("This site needs a login, so it can't be imported by link.");
    expect(friendlyScrapeError("not_listing")).toBe("That link isn't a single yacht listing.");
    expect(friendlyScrapeError("invalid_url")).toBe("Paste a full https:// listing link.");
    expect(friendlyScrapeError("rate_limited")).toBe(
      "You've hit the limit of 10 imports an hour. Try again later.",
    );
  });

  it("falls back to the upstream message for unknown/missing codes — never raw exception text", () => {
    expect(friendlyScrapeError(undefined)).not.toMatch(/Failed to construct|TypeError|fetch/i);
    expect(friendlyScrapeError("something-new")).toBe(friendlyScrapeError("upstream"));
  });
});

describe("scrapeYachtFromUrl error handling", () => {
  it("surfaces the contract's { error, code } as a friendly ScrapeError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ error: "raw upstream text nobody should see", code: "login_wall" }),
      { status: 422 },
    )));
    await expect(scrapeYachtFromUrl("https://example.com/boat")).rejects.toMatchObject({
      message: "This site needs a login, so it can't be imported by link.",
      code: "login_wall",
    });
  });

  it("never leaks a raw network/DOMException message — e.g. a client-side timeout", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    try {
      await scrapeYachtFromUrl("https://example.com/boat");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ScrapeError);
      expect((err as Error).message).not.toMatch(/Failed to fetch|TypeError/);
    }
  });

  it("handles a non-JSON error page (proxy timeout HTML, etc.) with a friendly message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Gateway Timeout</html>", { status: 502 })));
    await expect(scrapeYachtFromUrl("https://example.com/boat")).rejects.toMatchObject({
      code: "upstream",
    });
  });

  it("shows the list-of-boats sentence for an inventory index", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ error: BOAT_LIST_MESSAGE, code: "not_listing" }),
      { status: 422 },
    )));
    await expect(scrapeYachtFromUrl("https://www.unitedyacht.com/used-yachts-for-sale/viking")).rejects.toMatchObject({
      message: BOAT_LIST_MESSAGE,
      code: "not_listing",
    });
  });

  it("maps a 429 without a JSON body to rate_limited", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("rate limited", { status: 429 })));
    await expect(scrapeYachtFromUrl("https://example.com/boat")).rejects.toMatchObject({
      code: "rate_limited",
    });
  });

  it("returns a listing on success", async () => {
    const body: ScrapeResult = {
      name: "2020 Test Boat", builder: "Test", model: null, type: "Motor Yacht", year: 2020,
      price: "$100,000", priceNum: 100000, lengthFt: 40, lengthM: 12.2, beamFt: null, beamM: null,
      maxSpeed: null, cabins: null, guests: null, range: null, engine: null, engineHours: null,
      location: null, imageUrl: null, source: "YachtWorld", url: "https://example.com/boat",
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
    const listing = await scrapeYachtFromUrl("https://example.com/boat");
    expect(listing.name).toBe("2020 Test Boat");
    expect(listing.price).toBe("$100,000");
  });
});

/* ------------------------------------------------------------------ */
/*  listingFromScrapeResult — estimatedFields / listingStatus / junk   */
/* ------------------------------------------------------------------ */

function draftScrape(over: Partial<ScrapeResult> = {}): ScrapeResult {
  return {
    name: "Test Boat", builder: "Builder", model: null, type: "Motor Yacht", year: 2020,
    price: "$500,000", priceNum: 500000, lengthFt: 40, lengthM: 12.2, beamFt: 13, beamM: 4,
    maxSpeed: 30, cabins: 2, guests: 4, range: 300, engine: "2x Diesel", engineHours: 500,
    location: "Seattle, WA", imageUrl: null, source: "YachtWorld", url: "https://example.com/boat",
    ...over,
  };
}

describe("listingFromScrapeResult", () => {
  it("carries estimatedFields through for C1's badges / winner exclusion", () => {
    const listing = listingFromScrapeResult(
      draftScrape({ estimatedFields: ["beam", "maxSpeed"] }),
      "https://example.com/boat",
    );
    expect(listing.estimatedFields).toEqual(["beam", "maxSpeed"]);
  });

  it("renders a feet-and-inches beam and guests when there is no cabin count", () => {
    const beam = listingFromScrapeResult(
      draftScrape({ beamFt: 15 + 5 / 12, beamM: 4.7 }),
      "https://example.com/boat",
    );
    expect(beam.beam).toBe(`15' 5" (4.7 m)`);
    const sleeps = listingFromScrapeResult(
      draftScrape({ cabins: null, guests: 5 }),
      "https://example.com/boat",
    );
    expect(sleeps.cabins).toBe("5 guests");
    const neither = listingFromScrapeResult(
      draftScrape({ cabins: null, guests: null }),
      "https://example.com/boat",
    );
    expect(neither.cabins).toBe("N/A");
  });

  it("defaults estimatedFields to empty when the server omits it", () => {
    const listing = listingFromScrapeResult(draftScrape(), "https://example.com/boat");
    expect(listing.estimatedFields).toEqual([]);
  });

  it("marks a sold listing's price as Sold/0, never the old asking price — C6", () => {
    const listing = listingFromScrapeResult(
      draftScrape({ listingStatus: "sold", lastAskingPrice: "$500,000" }),
      "https://example.com/boat",
    );
    expect(listing.listingStatus).toBe("sold");
    expect(listing.price).toBe("Sold");
    expect(listing.priceNum).toBe(0);
    expect(listing.lastAskingPrice).toBe("$500,000");
  });

  it("never keeps the string null or a blank price", () => {
    const listing = listingFromScrapeResult(
      draftScrape({ price: "null", priceNum: null, priceLabel: "Price on Request" }),
      "https://example.com/boat",
    );
    expect(listing.price).toBe("Price on Request");
    expect(listing.price).not.toBe("null");
    const blank = listingFromScrapeResult(
      draftScrape({ price: "", priceNum: null }),
      "https://example.com/boat",
    );
    expect(blank.price).toBe("Price on Request");
  });

  it("defaults listingStatus to active", () => {
    const listing = listingFromScrapeResult(draftScrape(), "https://example.com/boat");
    expect(listing.listingStatus).toBe("active");
  });

  it("P1-3: null, empty, and the string 'null' become Price on Request and cannot win", () => {
    const url = "https://example.com/boat";
    for (const price of [null, "", "null", "NULL", " null "] as const) {
      const listing = listingFromScrapeResult(draftScrape({ price, priceNum: 999999 }), url);
      expect(listing.price).toBe("Price on Request");
      expect(listing.price.toLowerCase()).not.toContain("null");
      expect(listing.priceNum).toBe(0);
      expect(comparablePriceNum(listing)).toBe(0);
    }
    expect(displayPrice(null)).toBe("Price on Request");
    expect(displayPrice("")).toBe("Price on Request");
    expect(displayPrice("null")).toBe("Price on Request");
    expect(displayPrice("undefined")).toBe("Price on Request");
    expect(displayPrice("$1,200,000")).toBe("$1,200,000");
    expect(displayPrice("null", "sold")).toBe("Sold");
    expect(comparablePriceNum({ price: "null", priceNum: 10, listingStatus: "active" })).toBe(0);
    expect(comparablePriceNum({ price: "$10", priceNum: 10, listingStatus: "sold" })).toBe(0);
    expect(comparablePriceNum({ price: "$10", priceNum: 10, estimatedFields: ["price"] })).toBe(0);
  });

  it("keeps a screenshot capture id and drops one the import GET would reject", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const kept = listingFromScrapeResult(
      draftScrape({ savedImportId: id.toUpperCase(), source: "Screenshots" }),
      "https://www.yachtworld.com/yacht/1",
    );
    expect(kept.savedImportId).toBe(id);
    expect(savedCaptureId(id)).toBe(id);
    const dropped = listingFromScrapeResult(
      draftScrape({ savedImportId: "not-a-uuid" }),
      "https://www.yachtworld.com/yacht/1",
    );
    expect(dropped.savedImportId).toBeUndefined();
    expect(withSavedImportId(dropped, id).savedImportId).toBe(id);
    expect(withSavedImportId(kept, "nope")).toBe(kept);
  });

  it("treats a root-relative listing file as a direct card photo", () => {
    expect(directListingPhoto("/listings/journey/hero.jpg")).toBe("/listings/journey/hero.jpg");
    expect(directListingPhoto("https://grayyachts.com/listings/journey/hero.jpg")).toBeNull();
    expect(directListingPhoto("/listings/../secret.jpg")).toBeNull();
    expect(directListingPhoto("/api/yacht-image?id=abc")).toBeNull();
  });

  it("never renders year 0 or the literal strings false/null/undefined — C7", () => {
    const listing = listingFromScrapeResult(
      draftScrape({ year: 0, location: "false", builder: "null", name: "undefined" }),
      "https://example.com/boat",
    );
    expect(displayYear(listing.year)).toBeNull();
    expect(listing.location).toBe("Unknown");
    expect(listing.builder).toBe("Unknown");
    expect(listing.name).toBe("Unknown Yacht");
  });
});

/* ------------------------------------------------------------------ */
/*  displayYear                                                        */
/* ------------------------------------------------------------------ */

describe("displayYear", () => {
  it("hides a year of 0", () => {
    expect(displayYear(0)).toBeNull();
  });
  it("shows a real year", () => {
    expect(displayYear(2020)).toBe("2020");
  });
});

/* ------------------------------------------------------------------ */
/*  sanitizeJunkString                                                 */
/* ------------------------------------------------------------------ */

describe("sanitizeJunkString", () => {
  it("strips literal false/null/undefined text, case-insensitively", () => {
    expect(sanitizeJunkString("false")).toBeNull();
    expect(sanitizeJunkString("NULL")).toBeNull();
    expect(sanitizeJunkString("Undefined")).toBeNull();
  });
  it("strips empty/whitespace-only strings", () => {
    expect(sanitizeJunkString("")).toBeNull();
    expect(sanitizeJunkString("   ")).toBeNull();
  });
  it("strips null/undefined input", () => {
    expect(sanitizeJunkString(null)).toBeNull();
    expect(sanitizeJunkString(undefined)).toBeNull();
  });
  it("passes through a real value, trimmed", () => {
    expect(sanitizeJunkString("  Seattle, WA  ")).toBe("Seattle, WA");
  });
});

/* ------------------------------------------------------------------ */
/*  validateListingUrl — C7                                            */
/* ------------------------------------------------------------------ */

describe("validateListingUrl", () => {
  it("accepts a well-formed https URL", () => {
    const result = validateListingUrl("https://www.yachtworld.com/yacht/123");
    expect(result).toEqual({ ok: true, url: "https://www.yachtworld.com/yacht/123" });
  });

  it("trims surrounding whitespace", () => {
    const result = validateListingUrl("  https://example.com/boat  ");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.url).toBe("https://example.com/boat");
  });

  it("rejects http:// with the same friendly message as other invalid input", () => {
    const result = validateListingUrl("http://example.com/boat");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toBe(friendlyScrapeError("invalid_url"));
  });

  it("rejects junk input without throwing a raw URL-constructor exception", () => {
    const result = validateListingUrl("hello boat");
    expect(result).toEqual({ ok: false, message: friendlyScrapeError("invalid_url") });
  });

  it("rejects empty input", () => {
    expect(validateListingUrl("").ok).toBe(false);
    expect(validateListingUrl("   ").ok).toBe(false);
  });

  it("rejects javascript: and ftp: schemes", () => {
    expect(validateListingUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateListingUrl("ftp://example.com/x").ok).toBe(false);
  });

  it("P0-3: rejects a URL longer than 2,048 characters with a friendly message", () => {
    const base = "https://example.com/";
    const accepted = base + "a".repeat(MAX_LISTING_URL_LENGTH - base.length);
    expect(accepted).toHaveLength(MAX_LISTING_URL_LENGTH);
    expect(validateListingUrl(accepted)).toEqual({ ok: true, url: accepted });

    const tooLong = accepted + "b";
    expect(tooLong).toHaveLength(MAX_LISTING_URL_LENGTH + 1);
    const result = validateListingUrl(tooLong);
    expect(result).toEqual({ ok: false, message: LISTING_URL_TOO_LONG });
    if (!result.ok) {
      expect(result.message).toMatch(/too long/i);
      expect(result.message).not.toMatch(/Failed to construct|TypeError|null/);
    }
  });

  it("P0-3: a 2,100-character Facebook-style link is rejected before import", () => {
    const facebook = "https://www.facebook.com/share/" + "a".repeat(2100);
    expect(facebook.length).toBeGreaterThan(MAX_LISTING_URL_LENGTH);
    const result = validateListingUrl(facebook);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toBe(LISTING_URL_TOO_LONG);
  });
});

describe("slotIdAfterImport", () => {
  it("P0-3: keeps the previous yacht when the import fails", () => {
    expect(slotIdAfterImport("serenity-ii", { ok: false })).toBe("serenity-ii");
    expect(slotIdAfterImport("", { ok: false })).toBe("");
  });

  it("P0-3: replaces the slot only after a successful import", () => {
    expect(slotIdAfterImport("serenity-ii", { ok: true, yachtId: "lagoon-42" })).toBe("lagoon-42");
  });
});

describe("slotAfterFailedImport", () => {
  it("clears the typed URL, keeps the boat already in the slot, and keeps the error", () => {
    const message = "Could not read this listing right now. Please try again.";
    const next = slotAfterFailedImport({
      currentId: "journey",
      error: message,
    });
    expect(next.slotId).toBe("journey");
    expect(next.inputValue).toBe("");
    expect(next.error).toBe(message);
  });

  it("keeps an empty slot empty when the first import fails", () => {
    const next = slotAfterFailedImport({
      currentId: "",
      error: "Paste a full https:// listing link.",
    });
    expect(next.slotId).toBe("");
    expect(next.inputValue).toBe("");
    expect(next.error).toMatch(/https/);
  });
});

describe("Price on Request fixture", () => {
  it("renders Price on Request on the card and the comparison table and never wins the price row", () => {
    const unpriced = listingFromScrapeResult(
      draftScrape({
        name: "M/Y Quiet Ask",
        price: null,
        priceNum: 2_500_000,
        priceLabel: "Price on Request",
      }),
      "https://example.com/quiet-ask",
    );
    const priced = listingFromScrapeResult(
      draftScrape({ name: "M/V Journey", price: "$200,000", priceNum: 200_000 }),
      "https://example.com/journey",
    );

    // ComparisonCard and ComparisonTable both render displayPrice.
    expect(unpriced.price).toBe("Price on Request");
    expect(displayPrice(unpriced.price, unpriced.listingStatus)).toBe("Price on Request");
    expect(displayPrice(priced.price, priced.listingStatus)).toBe("$200,000");
    expect(unpriced.priceNum).toBe(0);
    expect(unpriced.price.toLowerCase()).not.toContain("null");
    expect(String(unpriced.priceNum)).not.toContain("2500000");

    const unpricedFirst = comparePrice(comparablePriceNum(unpriced), comparablePriceNum(priced));
    const pricedFirst = comparePrice(comparablePriceNum(priced), comparablePriceNum(unpriced));
    const neither = comparePrice(comparablePriceNum(unpriced), comparablePriceNum(unpriced));
    expect(unpricedFirst).not.toBe("a");
    expect(pricedFirst).not.toBe("b");
    expect(neither).toBe("tie");
    expect(comparablePriceNum(unpriced)).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/*  isSameListing — dedupe guard, C7                                   */
/* ------------------------------------------------------------------ */

describe("isSameListing", () => {
  const base = "https://www.unitedyacht.com/used-yachts-for-sale/2024-Viking-54--9694602";

  it("matches an identical URL", () => {
    expect(isSameListing(base, base)).toBe(true);
  });

  it("matches the same link with utm/fbclid tracking params and a trailing slash", () => {
    expect(isSameListing(base, base + "/?utm_source=fb&fbclid=abc123")).toBe(true);
  });

  it("matches regardless of hash fragment", () => {
    expect(isSameListing(base, base + "#gallery")).toBe(true);
  });

  it("treats www and the apex host as the same boat, including Gray Yachts", () => {
    expect(isSameListing(
      "https://www.grayyachts.com/fleet/journey/",
      "https://grayyachts.com/fleet/journey?utm_source=newsletter#photos",
    )).toBe(true);
    expect(isSameListing(
      "https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/",
      "https://yachtworld.com/yacht/2018-lagoon-50-9727102",
    )).toBe(true);
  });

  it("does not match two different listings", () => {
    expect(isSameListing(base, "https://www.yachtworld.com/yacht/other-999")).toBe(false);
  });

  it("falls back to a plain string compare if a URL fails to parse, without throwing", () => {
    expect(isSameListing("not a url", "not a url")).toBe(true);
    expect(isSameListing("not a url", "also not a url")).toBe(false);
  });

  it("P1-1: treats www, a trailing slash, tracking params, and a hash as the same yacht", () => {
    const plain = "https://yachtworld.com/yacht/2022-benetti-8267590";
    const decorated = "https://www.yachtworld.com/yacht/2022-benetti-8267590/?utm_source=fb&fbclid=abc#gallery";
    expect(isSameListing(plain, decorated)).toBe(true);
    expect(isSameListing(plain + "/", "HTTPS://WWW.YachtWorld.com/yacht/2022-benetti-8267590?fbclid=abc")).toBe(true);
  });

  it("P1-1: still tells two different listings on the same host apart", () => {
    expect(isSameListing(
      "https://www.yachtworld.com/yacht/111",
      "https://yachtworld.com/yacht/222/?ref=1",
    )).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/*  withoutDemoYachts — sanity check that existing behaviour holds      */
/* ------------------------------------------------------------------ */

describe("withoutDemoYachts", () => {
  it("keeps untouched demo yachts out of a freshly loaded catalog", () => {
    expect(withoutDemoYachts(SEED_YACHTS)).toEqual([]);
  });

  it("keeps a demo yacht that was edited or verified", () => {
    const edited = { ...SEED_YACHTS[0], verified: true };
    expect(withoutDemoYachts([edited])).toEqual([edited]);
  });

  it("keeps real imported yachts", () => {
    const real = listingFromScrapeResult(draftScrape(), "https://example.com/real-boat");
    expect(withoutDemoYachts([real])).toEqual([real]);
  });
});
