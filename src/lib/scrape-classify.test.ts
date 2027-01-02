import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cityStateLocation,
  classifyPageProblem,
  cleanLocation,
  cleanYear,
  dedupeAdjacentTokens,
  cabinCountFromText,
  approximateBeamFt,
  engineFromListing,
  engineHoursCorroborated,
  lengthWhenPageHasNoSpecTable,
  mainEngineHours,
  pageHasSpecSection,
  ERROR_MESSAGE,
  ERROR_STATUS,
  expiredListingPage,
  loginWallPage,
  maskGeneratorHours,
  formatFeetInches,
  formatStructuredEngine,
  guestsOnPage,
  labelledYear,
  nullUnsupportedPageSpecs,
  numberIsOnlyAmps,
  pageBeamFeet,
  parseFeetInches,
  parseStructuredEngine,
  ScrapeError,
  stripAmpHorsepower,
  yearFromTitle,
  soldListingPage,
  stripTrailingYearTail,
  valueStatedOnPage,
} from "./scrape-classify";

/* Synthetic snippets modelled on the pages the audit hit. Written by hand —
   no page was fetched to build these. */
const CRAIGSLIST_EXPIRED =
  "<title>craigslist | about | help</title><section><h2>This posting has expired.</h2><p>It is no longer available.</p></section>";
const FACEBOOK_WALL =
  '<title>Log in or sign up to view</title><div>See posts, photos and more on Facebook.</div>';
const CLOUDFLARE_BLOCK =
  "<title>Just a moment...</title><div id=\"cf-challenge-running\">Checking your browser before accessing.</div>";
const NOT_FOUND = "<title>Page Not Found | Denison Yachting</title><h1>404 - Not Found</h1>";

describe("classifyPageProblem", () => {
  it("calls a deleted or expired post expired, not blocked", () => {
    expect(classifyPageProblem(CRAIGSLIST_EXPIRED)).toBe("expired");
    expect(classifyPageProblem("This posting has been deleted by its author")).toBe("expired");
    expect(classifyPageProblem(NOT_FOUND)).toBe("expired");
    expect(classifyPageProblem("<p>This listing has been removed.</p>")).toBe("expired");
    expect(expiredListingPage(CRAIGSLIST_EXPIRED)).toBe(true);
  });

  it("treats an upstream 404 or 410 as expired regardless of body", () => {
    expect(classifyPageProblem("<title>Lovely boat</title>", 404)).toBe("expired");
    expect(classifyPageProblem("", 410)).toBe("expired");
  });

  it("calls a sign-in wall login_wall", () => {
    expect(classifyPageProblem(FACEBOOK_WALL)).toBe("login_wall");
    expect(loginWallPage("You must log in to view this content")).toBe(true);
    expect(classifyPageProblem("Please sign in to continue")).toBe("login_wall");
  });

  it("still calls a bot check blocked", () => {
    expect(classifyPageProblem(CLOUDFLARE_BLOCK)).toBe("blocked");
    expect(classifyPageProblem("Access Denied")).toBe("blocked");
    expect(classifyPageProblem("", 403)).toBe("blocked");
  });

  it("leaves a real listing page unflagged", () => {
    expect(
      classifyPageProblem(
        "<title>2018 Azimut 55S for sale in Fort Lauderdale</title><p>Beam: 15 ft 5 in</p>",
        200,
      ),
    ).toBeNull();
  });

  it("prefers the specific reason when a page carries both a tombstone and a 404 chrome", () => {
    // Craigslist's expired page also says "not found" in its furniture.
    expect(classifyPageProblem(`${CRAIGSLIST_EXPIRED} 404 not found`)).toBe("expired");
  });
});

describe("ScrapeError", () => {
  it("carries a friendly message and the contract status for each code", () => {
    expect(ERROR_STATUS.expired).toBe(404);
    expect(ERROR_STATUS.login_wall).toBe(422);
    expect(ERROR_STATUS.not_listing).toBe(422);
    expect(ERROR_STATUS.blocked).toBe(502);
    expect(ERROR_STATUS.invalid_url).toBe(400);
    expect(ERROR_STATUS.rate_limited).toBe(429);
    expect(ERROR_STATUS.upstream).toBe(502);
    const err = new ScrapeError("expired");
    expect(err.code).toBe("expired");
    expect(err.message).toBe(ERROR_MESSAGE.expired);
    // No raw exception text anywhere in the visitor-facing copy.
    for (const message of Object.values(ERROR_MESSAGE)) {
      expect(message).not.toMatch(/error:|Failed to construct|undefined|\bTypeError\b/i);
    }
  });
});

describe("soldListingPage", () => {
  it("recognises a sold / pending / off-market listing", () => {
    expect(soldListingPage("Status: Sold")).toBe(true);
    expect(soldListingPage("This yacht has been sold")).toBe(true);
    expect(soldListingPage("Sale Pending")).toBe(true);
    expect(soldListingPage("Under Contract")).toBe(true);
    expect(soldListingPage("SOLD 2019")).toBe(true);
    expect(soldListingPage("This listing is no longer available")).toBe(true);
    expect(soldListingPage("## SOLD")).toBe(true);
  });

  it("does not call a live listing sold because the page says the word", () => {
    // A brokerage footer boast must never zero a live boat's asking price.
    expect(soldListingPage("We have sold over 500 boats since 1948.")).toBe(false);
    expect(soldListingPage("Contact our sold listings team for comps")).toBe(false);
    expect(soldListingPage("2018 Azimut 55S — $1,190,000. Asking price firm.")).toBe(false);
  });
});

describe("cleanLocation / cleanYear", () => {
  it("rejects the stringified non-values an extractor returns for a missing field", () => {
    // Facebook Marketplace imported with location "false".
    for (const junk of ["false", "true", "null", "undefined", "N/A", "unknown", "—", "0", " "]) {
      expect(cleanLocation(junk)).toBeNull();
    }
    expect(cleanLocation("Fort Lauderdale, FL")).toBe("Fort Lauderdale, FL");
    expect(cleanLocation("  Seattle, WA  ")).toBe("Seattle, WA");
    // A place name split across a line break in the markup is one location.
    expect(cleanLocation("Fort Lauderdale,\n  Florida")).toBe("Fort Lauderdale, Florida");
    expect(cleanLocation("x".repeat(100))).toBeNull();
    expect(cleanLocation(null)).toBeNull();
  });

  it("rejects year 0 and out-of-range years", () => {
    expect(cleanYear(0, 2028)).toBeNull();
    expect(cleanYear(1899, 2028)).toBeNull();
    expect(cleanYear(2099, 2028)).toBeNull();
    expect(cleanYear(null, 2028)).toBeNull();
    expect(cleanYear(2018, 2028)).toBe(2018);
  });
});

describe("maskGeneratorHours", () => {
  it("hides generator hours from the engine-hour extractors", () => {
    // The Denison 55S printed ONLY "Generator Hours: 1,052" and it was
    // imported as the engine hours.
    const masked = maskGeneratorHours("Generator Hours: 1,052");
    expect(masked).not.toContain("1,052");
    expect(masked).toHaveLength("Generator Hours: 1,052".length);
    expect(maskGeneratorHours("Gen Hours: 900")).not.toContain("900");
    expect(maskGeneratorHours("Genset: 1200 hrs")).not.toContain("1200");
    expect(maskGeneratorHours("450 hours on generator")).not.toContain("450");
  });

  it("leaves real engine hours alone", () => {
    expect(maskGeneratorHours("Engine Hours: 1,340")).toContain("1,340");
    expect(maskGeneratorHours("Hours on the engines: 620")).toContain("620");
  });

  it("keeps the engine figure on a page that lists BOTH engine and generator hours", () => {
    /* The regression: the "N hours on generator" branch used to cross a
       newline, so "Engine Hours: 1,340 \n Generator Hours: 1,052" matched
       from the 1,340 through to "Generator" and masked the real figure —
       a page stating both came back with no engine hours at all. */
    for (const both of [
      "Engine Hours: 1,340\nGenerator Hours: 1,052",
      "Engine Hours: 1,340 | Generator Hours: 1,052",
      "Engine Hours: 1,340\n\nGen Hours: 900",
    ]) {
      const masked = maskGeneratorHours(both);
      expect(masked, both).toContain("1,340");
      expect(masked, both).not.toMatch(/1,052|\b900\b/);
    }
  });
});

describe("engineHoursCorroborated", () => {
  const DENISON = "- Cummins Onan generator 21.5 kW - 1052 hours";

  it("rejects the Denison generator figure the JSON extract reported as engine hours", () => {
    expect(engineHoursCorroborated(1052, DENISON)).toBeNull();
    expect(engineHoursCorroborated(1052, "Northern Lights genset - 1,052 hours")).toBeNull();
    expect(engineHoursCorroborated(450, "450 hours on generator")).toBeNull();
    expect(engineHoursCorroborated(900, "Gen Hours: 900")).toBeNull();
  });

  it("keeps the figure when the page also states it for the engines", () => {
    const both = `${DENISON}\nEngine Hours: 1,052`;
    expect(engineHoursCorroborated(1052, both)).toBe(1052);
    expect(engineHoursCorroborated(1340, "Engine Hours: 1,340\nGenerator Hours: 1,052")).toBe(1340);
  });

  it("rejects a generator figure even when a different engine figure is on the page", () => {
    const text = "Engine Hours: 1,340\n" + DENISON;
    expect(engineHoursCorroborated(1052, text)).toBeNull();
    expect(engineHoursCorroborated(1340, text)).toBe(1340);
  });

  it("keeps an extract figure the page does not mention as generator hours", () => {
    expect(engineHoursCorroborated(420, "LOA 55 ft\nTwin Volvo IPS")).toBe(420);
    expect(engineHoursCorroborated(1340, "Twin Volvo IPS with Onan generator, engine hours 1,340")).toBe(1340);
    expect(engineHoursCorroborated(null, DENISON)).toBeNull();
  });
});

describe("parseFeetInches", () => {
  const BEAM = /beam/;
  const fifteenFive = 15 + 5 / 12;
  it("reads a labelled feet-and-inches dimension to decimal feet", () => {
    expect(parseFeetInches("Beam: 15 ft 5 in", BEAM, { min: 3, max: 80 })).toBeCloseTo(fifteenFive, 5);
    expect(parseFeetInches("Beam 15' 5\"", BEAM, { min: 3, max: 80 })).toBeCloseTo(fifteenFive, 5);
    expect(parseFeetInches("Beam | 15’5”", BEAM, { min: 3, max: 80 })).toBeCloseTo(fifteenFive, 5);
    expect(parseFeetInches("Beam: 15 ft", BEAM, { min: 3, max: 80 })).toBe(15);
  });

  it("reads a spec-table row when the label and the figure are not on one line", () => {
    const elevenNine = 11 + 9 / 12;
    expect(parseFeetInches("| Beam | 11 ft 9 in |", BEAM, { min: 3, max: 80 })).toBeCloseTo(elevenNine, 5);
    expect(parseFeetInches("Beam\n11 ft 9 in", BEAM, { min: 3, max: 80 })).toBeCloseTo(elevenNine, 5);
    expect(parseFeetInches("| Beam |\n| 11 ft 9 in |", BEAM, { min: 3, max: 80 })).toBeCloseTo(elevenNine, 5);
    // A bad first hit must not hide the real row.
    expect(parseFeetInches("Beam: 2 ft\n| Beam | 11 ft 9 in |", BEAM, { min: 3, max: 80 })).toBeCloseTo(elevenNine, 5);
  });

  it("tolerates a label containing alternation or a capture group", () => {
    // The label is inlined into a bigger pattern; a capture group in it would
    // otherwise shift the feet/inches group numbers and break the parse.
    expect(parseFeetInches("Max Beam: 15 ft 5 in", /beam|width/, { min: 3, max: 80 })).toBeCloseTo(fifteenFive, 5);
    expect(parseFeetInches("Beam: 15 ft 5 in", /(beam)/, { min: 3, max: 80 })).toBeCloseTo(fifteenFive, 5);
    expect(parseFeetInches("Beam: 15 ft 5 in", /(?:beam)/, { min: 3, max: 80 })).toBeCloseTo(fifteenFive, 5);
  });

  it("returns null without the label, out of bounds, or on a bad inches figure", () => {
    expect(parseFeetInches("15 ft 5 in", BEAM, { min: 3, max: 80 })).toBeNull();
    expect(parseFeetInches("Beam: 200 ft", BEAM, { min: 3, max: 80 })).toBeNull();
    // 40 is not an inches figure; drop the dimension rather than report 15 ft
    // from a line we clearly misread.
    expect(parseFeetInches("Beam: 15 ft 40 in", BEAM, { min: 3, max: 80 })).toBeNull();
  });
});

describe("cityStateLocation", () => {
  it("reads an unlabelled City, State pair", () => {
    // Denison prints "Fort Lauderdale, Florida" with no "Location:" label.
    expect(cityStateLocation("2018 Azimut 55S — Fort Lauderdale, Florida")).toBe(
      "Fort Lauderdale, Florida",
    );
    expect(cityStateLocation("Lying Seattle, WA")).toBe("Seattle, WA");
  });

  it("does not invent a location from prose or a non-state", () => {
    expect(cityStateLocation("a lovely boat with teak decks")).toBeNull();
    expect(cityStateLocation("Seattle, Pacific Northwest")).toBeNull();
  });
});

describe("slug token tidying", () => {
  it("collapses adjacent repeated tokens", () => {
    // United Yacht: "2024-Viking-54-54-Convertible-NOMAD"
    expect(dedupeAdjacentTokens(["2024", "Viking", "54", "54", "Convertible", "Nomad"])).toEqual([
      "2024", "Viking", "54", "Convertible", "Nomad",
    ]);
    expect(dedupeAdjacentTokens(["Azimut", "azimut", "55s"])).toEqual(["Azimut", "55s"]);
    // Non-adjacent repeats are left alone — they may be meaningful.
    expect(dedupeAdjacentTokens(["54", "Viking", "54"])).toEqual(["54", "Viking", "54"]);
  });

  it("truncates a slug model at a trailing year, dropping the location tail", () => {
    // Denison: "55-Azimut-55s-2018-Fort-Lauderdale-Florida"
    expect(stripTrailingYearTail(["55s", "2018", "Fort", "Lauderdale", "Florida"], 2028)).toEqual([
      "55s",
    ]);
    // Nothing before the year: leave it, it may be the model itself.
    expect(stripTrailingYearTail(["2018", "Azimut"], 2028)).toEqual(["2018", "Azimut"]);
    // A 4-digit model that is not a plausible year survives.
    expect(stripTrailingYearTail(["Trophy", "2352", "Cuddy"], 2028)).toEqual([
      "Trophy", "2352", "Cuddy",
    ]);
  });
});

const NORDHAVN_PAGE = `# 2000 Nordhavn 46

| Year | 2000 |
| LOA | 46 ft |
| Beam | 15 ft 5 in |
| Engine Make | Lugger |
| Engine Model | 668D |
| Total Power | 105 hp |
| Alternator | 160-amp |
| Price | $449,000 |
`;

describe("yearFromTitle across the calendar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /* Local-time constructors: the code reads the local year, so the boundary
     falls in the same place whatever timezone runs the suite. */
  const DATES: [string, Date][] = [
    ["mid 2026", new Date(2026, 5, 15, 12)],
    ["the last second of 2026", new Date(2026, 11, 31, 23, 59, 59)],
    ["the first second of 2027", new Date(2027, 0, 1, 0, 0, 0)],
    ["the first second of 2028", new Date(2028, 0, 1, 0, 0, 0)],
  ];

  describe.each(DATES)("at %s", (_label, now) => {
    beforeEach(() => {
      vi.setSystemTime(now);
    });

    it.each([
      "boats.com © 2026",
      "boats.com ©2026",
      "Copyright © 2026 boats.com",
      "Copyright 2026 boats.com",
      "© Boats Group 2026. All rights reserved.",
      "boats.com © 2005-2026",
      "boats.com © 2005 – 2026",
    ])("does not read a model year from %s", (title) => {
      expect(yearFromTitle(title, 2030)).toBeNull();
    });

    it.each([
      ["2000 Nordhavn 46 | boats.com © 2026", 2000],
      ["© 2026 boats.com | 2000 Nordhavn 46", 2000],
      ["© boats.com | 2024 Viking 54", 2024],
      ["© boats.com - 2024 Viking 54", 2024],
      ["© 2026 - 2024 Viking 54", 2024],
      ["© boats.com\n2024 Viking 54", 2024],
      ["2026 Riva", 2026],
      ["2027 Riva", 2027],
    ])("reads the boat's year from %s", (title, year) => {
      expect(yearFromTitle(title, 2030)).toBe(year);
    });
  });

  it("does not let last year's footer replace a new boat's year", () => {
    vi.setSystemTime(new Date(2027, 0, 1));
    // The title names a 2027; the notice makes a current year untrusted, and
    // the stale 2026 must not be returned in its place.
    expect(yearFromTitle("2027 Riva | boats.com © 2026", 2029)).toBeNull();
  });

  it("still refuses a year beyond maxYear", () => {
    vi.setSystemTime(new Date(2027, 0, 1));
    expect(yearFromTitle("2030 Riva", 2029)).toBeNull();
  });
});

describe("page year and structured engine", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 0, 1));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("takes the historical year from a title and the labelled Year cell", () => {
    expect(yearFromTitle("2000 Nordhavn 46 | boats.com © 2026", 2028)).toBe(2000);
    expect(yearFromTitle("boats.com © 2026", 2028)).toBeNull();
    expect(labelledYear(NORDHAVN_PAGE, 2028)).toBe(2000);
  });

  it("reads make, model, and horsepower from a spec table and ignores amp readings", () => {
    const engine = parseStructuredEngine(NORDHAVN_PAGE);
    expect(engine).toEqual({ make: "Lugger", model: "668D", horsepower: 105 });
    expect(formatStructuredEngine(engine)).toBe("Lugger 668D 105 hp");
    expect(numberIsOnlyAmps(NORDHAVN_PAGE, 160)).toBe(true);
    expect(numberIsOnlyAmps(NORDHAVN_PAGE, 105)).toBe(false);
    expect(stripAmpHorsepower("Lugger 668D 160hp", NORDHAVN_PAGE)).toBe("Lugger 668D");
  });

  it("renders feet and inches and keeps a Sleeps line as guests", () => {
    expect(formatFeetInches(15 + 5 / 12)).toBe(`15' 5"`);
    expect(formatFeetInches(11 + 9 / 12)).toBe(`11' 9"`);
    expect(formatFeetInches(15)).toBe("15 ft");
    expect(pageBeamFeet("| Beam |\n| 11 ft 9 in |")).toBeCloseTo(11 + 9 / 12, 5);
    expect(guestsOnPage("Sleeps 5", 5)).toBe(true);
    expect(guestsOnPage("a J/105 with a roomy cockpit", 5)).toBe(false);
  });

  it("nulls numeric specs the page does not state and keeps the ones it does", () => {
    const out = nullUnsupportedPageSpecs({
      maxSpeed: 7,
      range: 2000,
      cabins: 1,
      guests: 5,
      beamFt: 15,
      beamM: 4.6,
      engineHours: 400,
      engine: "Lugger 668D 105 hp",
      estimatedFields: ["maxSpeed", "range", "cabins", "guests"],
    }, NORDHAVN_PAGE);
    expect(out.maxSpeed).toBeNull();
    expect(out.range).toBeNull();
    expect(out.cabins).toBeNull();
    expect(out.guests).toBeNull();
    expect(out.engineHours).toBeNull();
    expect(out.beamFt).toBeCloseTo(15 + 5 / 12, 5);
    expect(out.engine).toBe("Lugger 668D 105 hp");
    expect(out.estimatedFields).toBeUndefined();
    const amps = nullUnsupportedPageSpecs({
      maxSpeed: null, range: null, cabins: null, guests: null,
      beamFt: null, beamM: null, engineHours: null, engine: "Lugger 668D 160hp",
    }, NORDHAVN_PAGE);
    expect(amps.engine).toBeNull();
  });

  it("recognizes stated specs across units, counts, and comma hours", () => {
    expect(valueStatedOnPage("lengthFt", 59, "LOA 59 ft")).toBe(true);
    expect(valueStatedOnPage("lengthFt", 59, "59'")).toBe(true);
    expect(valueStatedOnPage("lengthFt", 59, "18.29 m")).toBe(true);
    expect(valueStatedOnPage("lengthFt", 34.5, "Length 34.5 ft")).toBe(true);
    expect(valueStatedOnPage("lengthFt", 59, "a 40 ft tender")).toBe(false);
    expect(valueStatedOnPage("beamFt", 15 + 5 / 12, `Beam 15' 5"`)).toBe(true);
    expect(valueStatedOnPage("beamFt", 15 + 5 / 12, "Beam: 15 ft 5 in")).toBe(true);
    expect(valueStatedOnPage("engine", "3x Cummins QSC 8.3", "Powered by 3 x Cummins QSC 8.3 diesels")).toBe(true);
    expect(valueStatedOnPage("engine", "3x Cummins QSC 8.3", "Triple Cummins QSC 8.3. 3 engines total.")).toBe(true);
    expect(valueStatedOnPage("engineHours", 8953, "Engine hours 8,953")).toBe(true);
    expect(valueStatedOnPage("engineHours", 8953, "Engine usage (hours) | 8953")).toBe(true);
    expect(valueStatedOnPage("engineHours", 8953, "Lugger 668D main engine (8953 hrs.)")).toBe(true);
    expect(valueStatedOnPage("engineHours", 311, "Yanmar 3GM 30hp wing engine (311 hrs)")).toBe(true);
    expect(valueStatedOnPage("maxSpeed", 8.75, "Cruising Speed | 8.75 kn")).toBe(false);
    expect(valueStatedOnPage("maxSpeed", 30, "Max Speed | 30 knots")).toBe(true);
    expect(cabinCountFromText("The three-stateroom layout")).toBe(3);
    expect(cabinCountFromText("Guest Cabins—")).toBeNull();
    expect(cabinCountFromText("| Guest Cabins | 2 |")).toBe(2);
  });

  it("reads engine count, make, and model from listing prose and spec rows", () => {
    expect(engineFromListing("3 engines total\nTriple Cummins QSC 8.3 diesels\nTotal power 1779 hp\nTotal power 593 hp each")).toBe("3x Cummins QSC 8.3");
    expect(engineFromListing("Engine Yanmar 2GM 20F\nTotal power 20 hp\n1 engine total")).toBe("Yanmar 2GM 20F 20 hp");
    expect(engineFromListing("Universal M-25 XP diesel, 23 hp, 3 cylinder")).toBe("Universal M-25 XP 23 hp");
    expect(engineFromListing("| Engine Make | Lugger |\n| Engine Model | L-668D |\n| Power | 105 hp |\n| Alternator | 160-amp |")).toBe("Lugger L-668D 105 hp");
    expect(engineFromListing(
      "Lugger 668D main engine (8953 hrs.)\nYanmar 3GM 30hp wing engine (311 hrs)\n8hp bow thruster\nNorthern Lights 12kW generator (5240 hrs.)",
    )).toBe("Lugger 668D");
    expect(mainEngineHours("Lugger 668D main engine (8,953 hrs.)\nYanmar 3GM wing engine (311 hrs)\nreplaced approx. 30 hrs ago\ngenerator (5240 hrs.)")).toBe(8953);
    expect(mainEngineHours("Universal M-25 XP diesel, 23 hp")).toBeNull();
  });

  it("keeps an approximate length only when the page has no spec table", () => {
    expect(pageHasSpecSection("| Length | 46 ft |\n| Beam | 15 ft 5 in |")).toBe(true);
    expect(pageHasSpecSection("### Description\nLugger 668D main engine (8953 hrs.)")).toBe(false);
    expect(lengthWhenPageHasNoSpecTable({
      hasSpecTable: false, statedFt: null, extractedFt: 46, modelFt: 46,
    })).toEqual({ lengthFt: 46, approximate: true });
    expect(lengthWhenPageHasNoSpecTable({
      hasSpecTable: false, statedFt: null, extractedFt: 99, modelFt: 46,
    })).toEqual({ lengthFt: 46, approximate: true });
    expect(lengthWhenPageHasNoSpecTable({
      hasSpecTable: true, statedFt: 46, extractedFt: 46, modelFt: 46,
    })).toEqual({ lengthFt: null, approximate: false });
    expect(approximateBeamFt(null, 14, 11)).toBeNull();
    expect(approximateBeamFt(null, 11, 11.2)).toBe(11);
    expect(approximateBeamFt(15.4, 14, 11)).toBeNull();
  });

  it("keeps guests when the page says Sleeps N", () => {
    const out = nullUnsupportedPageSpecs({
      maxSpeed: null, range: null, cabins: 3, guests: 5,
      beamFt: null, beamM: null, engineHours: null, engine: null,
    }, "Sleeps 5\nLOA 34 ft");
    expect(out.guests).toBe(5);
    expect(out.cabins).toBeNull();
  });
});
