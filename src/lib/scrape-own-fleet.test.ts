import { describe, expect, it } from "vitest";
import { isHiddenSlug, vessels } from "./fleet";
import {
  fleetListingFacts,
  ownFleetListing,
  ownFleetSlug,
  parseFleetLength,
  parseFleetPrice,
  splitFleetMake,
  type OwnFleetRecord,
} from "./scrape-own-fleet";

describe("ownFleetSlug", () => {
  it("recognises our own fleet URLs on either host", () => {
    expect(ownFleetSlug("https://grayyachts.com/fleet/journey")).toBe("journey");
    expect(ownFleetSlug("https://www.grayyachts.com/fleet/journey")).toBe("journey");
    expect(ownFleetSlug("https://grayyachts.com/fleet/journey/")).toBe("journey");
    // Verbatim, not folded: /fleet/[slug] matches v.slug exactly, so
    // /fleet/Poulsbo 404s on the real site and must not resolve here either.
    expect(ownFleetSlug("https://grayyachts.com/fleet/Poulsbo")).toBe("Poulsbo");
    expect(ownFleetListing("https://grayyachts.com/fleet/Poulsbo")).toEqual({ found: false });
  });

  it("returns null for anything that is not one of our listing pages", () => {
    expect(ownFleetSlug("https://grayyachts.com/")).toBeNull();
    expect(ownFleetSlug("https://grayyachts.com/fleet")).toBeNull();
    expect(ownFleetSlug("https://grayyachts.com/fleet/journey/extra")).toBeNull();
    expect(ownFleetSlug("https://www.yachtworld.com/fleet/journey")).toBeNull();
    // A lookalike host must not be served from our own records.
    expect(ownFleetSlug("https://grayyachts.com.evil.test/fleet/journey")).toBeNull();
    expect(ownFleetSlug("not a url")).toBeNull();
  });
});

describe("parseFleetLength", () => {
  it("reads every length format the fleet module actually uses", () => {
    expect(parseFleetLength("38'")).toBe(38);
    expect(parseFleetLength("34.5'")).toBe(34.5);
    expect(parseFleetLength("24'6\"")).toBe(24.5);
    expect(parseFleetLength("50'0\"")).toBe(50);
    expect(parseFleetLength("35'5\"")).toBe(35.4);
  });

  it("returns null rather than a half-read number", () => {
    expect(parseFleetLength("")).toBeNull();
    expect(parseFleetLength("about forty feet")).toBeNull();
    expect(parseFleetLength("24'15\"")).toBeNull();
  });

  it("parses the length of every vessel we list", () => {
    for (const vessel of vessels) {
      expect(parseFleetLength(vessel.length), `${vessel.slug ?? vessel.name}`).not.toBeNull();
    }
  });
});

describe("parseFleetPrice", () => {
  it("reads the numeric asking price, qualifiers included", () => {
    expect(parseFleetPrice("$249,000")).toBe(249000);
    expect(parseFleetPrice("$200,000")).toBe(200000);
    // "OBO" is a negotiating note, not a reason to drop a real asking price.
    expect(parseFleetPrice("$35,000 OBO")).toBe(35000);
    expect(parseFleetPrice("Price on request")).toBeNull();
  });
});

describe("splitFleetMake", () => {
  it("splits the combined make field into builder and model", () => {
    expect(splitFleetMake("Cobalt 293")).toEqual({ builder: "Cobalt", model: "293" });
    expect(splitFleetMake("Custom Norsco Aluminum Patrol")).toEqual({
      builder: "Custom",
      model: "Norsco Aluminum Patrol",
    });
    expect(splitFleetMake("Yamaha")).toEqual({ builder: "Yamaha", model: null });
    expect(splitFleetMake("")).toEqual({ builder: null, model: null });
  });
});

describe("ownFleetListing", () => {
  it("answers a real fleet slug from our own records, never the network", () => {
    const vessel = vessels.find((v) => v.slug)!;
    const result = ownFleetListing(`https://grayyachts.com/fleet/${vessel.slug}`);
    expect(result?.found).toBe(true);
    const record = (result as { found: true; record: OwnFleetRecord }).record;
    // The whole point: our own name and price, not a stale deployed title.
    expect(record.name).toBe(vessel.name);
    expect(record.source).toBe("Gray Yachts");
    expect(record.location).toBe(vessel.location);
    expect(record.year).toBe(vessel.year);
    expect(record.priceNum).toBe(parseFleetPrice(vessel.price));
    expect(record.lengthFt).toBe(parseFleetLength(vessel.length));
    // Absolute: a consumer off grayyachts.com cannot resolve the site-relative
    // path the fleet module stores, and the photo pipeline wants http(s).
    expect(record.imageUrl).toBe(`https://grayyachts.com${vessel.image}`);
    expect(record.imageUrl).toMatch(/^https:\/\//);
  });

  it("fills every contract field explicitly, so no key is simply missing", () => {
    const vessel = vessels.find((v) => v.slug)!;
    const result = ownFleetListing(`https://grayyachts.com/fleet/${vessel.slug}`);
    const record = (result as { found: true; record: OwnFleetRecord }).record;
    for (const key of [
      "name", "builder", "model", "type", "year", "price", "priceNum", "lengthFt",
      "lengthM", "beamFt", "beamM", "maxSpeed", "cabins", "guests", "range",
      "engine", "engineHours", "location", "imageUrl", "source", "url", "flags",
      "confidence", "listingStatus", "estimatedFields",
    ]) {
      expect(record, key).toHaveProperty(key);
    }
    // Brochure figures are listing facts. Nothing here is an estimate.
    expect(record.estimatedFields).toEqual([]);
    expect(record.guests).toBeNull();
    expect(record.type).toBeNull();
  });

  it("fills beam, speed, cabins, range, engine, and hours from each brochure", () => {
    /* Every number is one the brochure or fleet card actually prints.
       A null means that boat's copy does not state the figure — we do not
       guess it. */
    const expected: Record<string, {
      beamFt: number | null;
      maxSpeed: number | null;
      cabins: number | null;
      range: number | null;
      engine: string | null;
      engineHours: number | null;
    }> = {
      poulsbo: { beamFt: 12, maxSpeed: 40, cabins: null, range: 500, engine: "Twin 550hp gasoline engines — 1,100hp total", engineHours: null },
      "playa-linda": { beamFt: 14, maxSpeed: null, cabins: 2, range: null, engine: "Yanmar 4JH2TE, 62hp diesel — direct drive", engineHours: 900 },
      seawulff: { beamFt: null, maxSpeed: null, cabins: 2, range: null, engine: "Saab 2-cyl diesel, 30hp — starts clean", engineHours: null },
      "dub-sea": { beamFt: 9.5, maxSpeed: null, cabins: null, range: null, engine: "Twin MerCruiser 350 MAG MPI — 600hp total", engineHours: 780 },
      "yamaha-252se": { beamFt: 8.5, maxSpeed: null, cabins: null, range: null, engine: "Twin Yamaha 1.8L High Output jet engines", engineHours: null },
      "moby-dick": { beamFt: null, maxSpeed: null, cabins: null, range: null, engine: "Mercury 175hp outboard — low hours", engineHours: null },
      neverland: { beamFt: 8.3, maxSpeed: null, cabins: 2, range: null, engine: "Single Mercury outboard · 1,200 hours", engineHours: 1200 },
      "un-reel-2": { beamFt: 8.5, maxSpeed: null, cabins: null, range: null, engine: "Mercury 175XL outboard · 1,505 hours", engineHours: 1505 },
      "jeanneau-nc-695": { beamFt: 8.3, maxSpeed: null, cabins: 2, range: null, engine: "Trimmable Mercury 150hp · 1,100 hours", engineHours: 1100 },
      "miss-maggie-ii": { beamFt: 10.8, maxSpeed: null, cabins: null, range: null, engine: "Single diesel inboard — economical to run", engineHours: null },
      jimmie: { beamFt: null, maxSpeed: null, cabins: null, range: null, engine: "Twin outboard power — simple to service", engineHours: null },
      "sau-ping": { beamFt: null, maxSpeed: null, cabins: null, range: null, engine: "Twin MerCruiser 8.2L V-drives · 750hp", engineHours: 600 },
      "nc-695-weekender": { beamFt: 8.3, maxSpeed: null, cabins: null, range: null, engine: "Single outboard — simple to service", engineHours: null },
      "cobalt-343": { beamFt: null, maxSpeed: null, cabins: null, range: null, engine: "Twin MerCruiser power", engineHours: 181 },
      "ocean-alexander-548": { beamFt: null, maxSpeed: null, cabins: 2, range: null, engine: "Twin diesel inboards — walk-in engine room", engineHours: null },
      "blue-pearl": { beamFt: null, maxSpeed: null, cabins: null, range: null, engine: "Twin Crusader 350hp 7.4L V8 gas — 919 hours", engineHours: 919 },
      kudu: { beamFt: 10, maxSpeed: null, cabins: null, range: null, engine: "Twin Mercury 300hp outboards — approx. 320 hours", engineHours: 320 },
      journey: { beamFt: 10.5, maxSpeed: null, cabins: null, range: null, engine: "Twin Volvo Penta D4-300 diesels, 300hp each — 2023 repower, 853/853 hours", engineHours: 853 },
    };

    const slugs = vessels.filter((v) => v.slug).map((v) => v.slug as string);
    expect(Object.keys(expected).filter((s) => !isHiddenSlug(s)).sort()).toEqual([...slugs].sort());

    for (const slug of slugs) {
      const result = ownFleetListing(`https://grayyachts.com/fleet/${slug}`);
      expect(result?.found, slug).toBe(true);
      const record = (result as { found: true; record: OwnFleetRecord }).record;
      const want = expected[slug];
      expect(record.beamFt, `${slug} beam`).toBe(want.beamFt);
      expect(record.maxSpeed, `${slug} speed`).toBe(want.maxSpeed);
      expect(record.cabins, `${slug} cabins`).toBe(want.cabins);
      expect(record.range, `${slug} range`).toBe(want.range);
      expect(record.engine, `${slug} engine`).toBe(want.engine);
      expect(record.engineHours, `${slug} hours`).toBe(want.engineHours);
      expect(record.estimatedFields, slug).toEqual([]);
      if (want.beamFt) {
        expect(record.beamM, `${slug} beam m`).toBe(Math.round(want.beamFt * 0.3048 * 10) / 10);
      } else {
        expect(record.beamM, slug).toBeNull();
      }
      // www and the apex host are the same boat.
      const viaWww = ownFleetListing(`https://www.grayyachts.com/fleet/${slug}`);
      expect((viaWww as { found: true; record: OwnFleetRecord }).record.name).toBe(record.name);
    }

    // The helper and the record agree, including a boat whose brochure is the source.
    expect(fleetListingFacts(undefined).engine).toBeNull();
  });

  it("derives sold status from the badge rather than assuming every boat is live", () => {
    /* Vessel has no status field, so `badge` is the only place a sold marker
       can appear. Asserting "active" would put our own sold boat on a card
       with a live asking price. */
    const live = vessels.find((v) => v.slug)!;
    const liveRecord = (
      ownFleetListing(`https://grayyachts.com/fleet/${live.slug}`) as {
        found: true; record: OwnFleetRecord;
      }
    ).record;
    // Nothing in the fleet is badged sold today, so every vessel reads active.
    expect(liveRecord.listingStatus).toBe("active");
    expect(liveRecord.price).toBe(live.price);

    // Every vessel currently listed is live; none is wrongly marked sold.
    for (const vessel of vessels.filter((v) => v.slug)) {
      const r = (
        ownFleetListing(`https://grayyachts.com/fleet/${vessel.slug}`) as {
          found: true; record: OwnFleetRecord;
        }
      ).record;
      expect(r.listingStatus, vessel.slug).toBe(
        /\b(?:sold|sale\s*pending|under\s*contract)\b/i.test(vessel.badge ?? "") ? "sold" : "active",
      );
    }
  });

  it("reports an unknown slug as not-a-listing", () => {
    expect(ownFleetListing("https://grayyachts.com/fleet/no-such-boat")).toEqual({ found: false });
  });

  it("declines URLs that are not ours", () => {
    expect(ownFleetListing("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/")).toBeNull();
  });
});
