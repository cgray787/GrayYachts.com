/**
 * The shared /api/scrape-yacht contract: Firecrawl v2 on the wire, typed
 * error codes, sold handling, and estimate labelling.
 *
 * Every page here is a hand-written fixture modelled on what the compare-tool
 * audit found. Nothing is fetched.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { fetchBoatsGroupListing } from "@/lib/boats-group-api";
import { capturedYacht } from "@/lib/captured-yacht";
import { vessels } from "@/lib/fleet";
import { ERROR_MESSAGE } from "@/lib/scrape-classify";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { extractWithVision } from "@/lib/yacht-screenshot-extract";
import { resolveYachtPhoto } from "@/lib/resolve-yacht-photo";
import { GET, firecrawlV2Body, SCRAPED_AT_HEADER, cachedScrapeIsFresh } from "./route";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));
vi.mock("@/lib/boats-group-api", () => ({ fetchBoatsGroupListing: vi.fn() }));
vi.mock("@/lib/yacht-photo-store", () => ({
  photoBucket: vi.fn(async () => ({ get: async () => null, put: vi.fn() })),
  savedPhotoUrl: (id: string) => `/api/yacht-image?id=${id}`,
}));
vi.mock("@/lib/resolve-yacht-photo", () => ({
  resolveYachtPhoto: vi.fn(async () => "/api/yacht-image?id=" + "a".repeat(64)),
}));
vi.mock("@/lib/captured-yacht", () => ({ capturedYacht: vi.fn(async () => null) }));
vi.mock("@/lib/yacht-screenshot-extract", () => ({ extractWithVision: vi.fn(async () => null) }));
vi.mock("@/lib/jev", () => ({ jev: vi.fn(async () => null), jevAvailable: () => false }));

const base = "https://grayyachts.com/api/scrape-yacht";
const DENISON =
  "https://www.denisonyachtsales.com/yacht-listings/55-Azimut-55s-2018-Fort-Lauderdale-Florida/7230991";

function req(listing: string, extra = "") {
  return new NextRequest(`${base}?url=${encodeURIComponent(listing)}${extra}`, {
    headers: { "cf-connecting-ip": "203.0.113.5" },
  });
}

/* ---------------- fixtures (hand-written) ---------------- */

/** Denison's sold 2018 Azimut 55S: generator hours only, beam + city on page. */
const DENISON_MARKDOWN = `# 2018 Azimut 55S

Fort Lauderdale, Florida

**SOLD 2019**

| Spec | Value |
| --- | --- |
| Year | 2018 |
| LOA | 55 ft |
| Beam | 15 ft 5 in |
| Price | $1,190,000 |
| Generator Hours | 1,052 |
| Engine | 2x Volvo Penta IPS 600 |
`;

const DENISON_HTML = `<!doctype html><html><head><title>2018 Azimut 55S | Denison Yachting</title>
<meta property="og:title" content="2018 Azimut 55S"></head><body>
<h1>2018 Azimut 55S</h1><p>Fort Lauderdale, Florida</p><p>Status: Sold</p>
<table><tr><td>Length Overall</td><td>55 ft</td></tr>
<tr><td>Beam</td><td>15 ft 5 in</td></tr>
<tr><td>Generator Hours</td><td>1,052</td></tr>
<tr><td>Asking Price</td><td>$1,190,000</td></tr></table>
${"<p>Lovely vessel, well maintained throughout her life with this owner.</p>".repeat(12)}
</body></html>`;

const CRAIGSLIST_EXPIRED_HTML = `<!doctype html><html><head><title>craigslist | about | help</title></head>
<body><section><h2>This posting has expired.</h2><p>It is no longer available.</p></section>
${"<p>craigslist is a community bulletin board.</p>".repeat(20)}</body></html>`;

const FACEBOOK_WALL_HTML = `<!doctype html><html><head><title>Log in or sign up to view</title></head>
<body><div>See posts, photos and more on Facebook.</div>
${"<div>Log in or sign up to view this content.</div>".repeat(20)}</body></html>`;

/** A live listing with no builder profile match, so nothing gets estimated. */
const LIVE_LISTING_MARKDOWN = `# 2018 Lagoon 50

Seattle, WA

| Spec | Value |
| --- | --- |
| Year | 2018 |
| LOA | 50 ft |
| Beam | 26 ft |
| Price | $750,000 |
| Max Speed | 9 knots |
| Cabins | 4 |
| Engine | 2x Yanmar 4JH57 |
`;

/** Build a Firecrawl v2 success envelope. */
function firecrawlV2Response(opts: {
  html?: string;
  markdown?: string;
  json?: Record<string, unknown> | null;
  title?: string;
  statusCode?: number;
  screenshot?: string | null;
}) {
  return Response.json({
    success: true,
    data: {
      html: opts.html ?? "",
      markdown: opts.markdown ?? "",
      // v2 answers structured extraction in data.json, not data.extract.
      json: opts.json ?? null,
      screenshot: opts.screenshot ?? null,
      metadata: {
        title: opts.title ?? "",
        ogImage: null,
        statusCode: opts.statusCode ?? 200,
      },
    },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = "test-key-not-a-real-secret";
  // A working limiter with full quota: the scrape policy fails CLOSED, so an
  // absent binding would 429 every test before it reached the pipeline.
  vi.mocked(getCloudflareContext).mockResolvedValue({
    env: { RATE_LIMITER: fakeLimiterNamespace() },
  } as never);
  vi.mocked(fetchBoatsGroupListing).mockResolvedValue(null as never);
  vi.mocked(capturedYacht).mockResolvedValue(null as never);
  fetchMock = vi.fn(async () => new Response("unavailable", { status: 503 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  delete process.env.FIRECRAWL_API_KEY;
});

/** Only answer the Firecrawl call; everything else fails like a blocked site. */
function onlyFirecrawl(response: Response | (() => Response)) {
  fetchMock.mockImplementation(async (input: unknown) => {
    const url = String(input);
    if (url.includes("api.firecrawl.dev")) {
      return typeof response === "function" ? response() : response;
    }
    return new Response("nope", { status: 503 });
  });
}

/* ---------------- A1: Firecrawl v2 ---------------- */

describe("A1 Firecrawl v2 migration", () => {
  it("calls the v2 scrape endpoint with the v2 formats body", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({ markdown: LIVE_LISTING_MARKDOWN, title: "2018 Lagoon 50" }),
    );
    await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));

    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("firecrawl"));
    expect(call, "Firecrawl must be called").toBeDefined();
    expect(call![0]).toBe("https://api.firecrawl.dev/v2/scrape");
    expect(String(call![0])).not.toContain("/v1/");

    const body = JSON.parse((call![1] as RequestInit).body as string);
    // extract -> formats:[{type:"json",...}]; screenshot@fullPage -> object form.
    expect(body.extract).toBeUndefined();
    const json = body.formats.find((f: unknown) => (f as { type?: string })?.type === "json");
    expect(json.prompt).toContain("yacht");
    expect(json.prompt).toMatch(/return null/i);
    expect(JSON.stringify(json.schema)).not.toMatch(/Benetti|Oasis 40M/i);
    expect(JSON.stringify(firecrawlV2Body("https://example.com/boat"))).not.toMatch(/Benetti Oasis/);
    expect(json.schema.properties.lengthFt).toBeDefined();
    const shot = body.formats.find((f: unknown) => (f as { type?: string })?.type === "screenshot");
    expect(shot).toEqual({ type: "screenshot", fullPage: true });
    expect(body.formats).toContain("html");
    expect(body.formats).toContain("markdown");
    expect(body.formats).not.toContain("extract");
    expect(body.formats).not.toContain("screenshot@fullPage");
  });

  it("asks boats.com to render the spec accordion without an extra click", () => {
    const boats = firecrawlV2Body("https://www.boats.com/power-boats/2000-nordhavn-46-10001500/");
    // The Dec 12 live HTML has no Boat Details control and no JSON-LD, so
    // there is nothing to click. One scroll plus a wait, a full DOM, and a
    // cache bypass. YachtWorld stays on the shared 5-credit body.
    expect(boats.onlyMainContent).toBe(false);
    expect(boats.maxAge).toBe(0);
    expect(boats.waitFor).toBeGreaterThan(0);
    expect(boats.actions).toEqual([{ type: "scroll", direction: "down" }]);
    expect(boats.formats).toContain("html");
    const yachtworld = firecrawlV2Body("https://www.yachtworld.com/yacht/2016-sea-ray-l590-fly-10219106/");
    expect(yachtworld).not.toHaveProperty("actions");
    expect(yachtworld).not.toHaveProperty("maxAge");
    expect(yachtworld).not.toHaveProperty("waitFor");
    expect(yachtworld).not.toHaveProperty("onlyMainContent");
  });

  it("reads the structured extraction from data.json", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown: "# 2018 Lagoon 50\n\nA catamaran.",
        title: "2018 Lagoon 50",
        json: {
          name: "2018 Lagoon 50",
          builder: "Lagoon",
          year: 2018,
          lengthFt: 50,
          beamFt: 26,
          price: "$750,000",
          priceNum: 750000,
          location: "Seattle, WA",
          engine: "2x Yanmar 4JH57",
        },
      }),
    );
    const res = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      name: "2018 Lagoon 50",
      builder: "Lagoon",
      year: 2018,
      lengthFt: 50,
      priceNum: 750000,
      location: "Seattle, WA",
    });
  });

  it("logs a non-ok Firecrawl status instead of swallowing it, and leaks no key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The v1 shutdown shape: 410 ENDPOINT_REMOVED.
    onlyFirecrawl(() =>
      Response.json({ error: "This endpoint has been removed", code: "ENDPOINT_REMOVED" }, { status: 410 }),
    );
    await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));

    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("410");
    expect(logged).toContain("Firecrawl");
    expect(logged).not.toContain("test-key-not-a-real-secret");
    warn.mockRestore();
  });
});

/* ---------------- A2/A3: error codes ---------------- */

describe("A2/A3 typed error codes", () => {
  it("answers a login wall with 422 login_wall rather than a 200 card", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: FACEBOOK_WALL_HTML,
        markdown: "Log in or sign up to view",
        title: "Log in or sign up to view",
      }),
    );
    const res = await GET(req("https://www.facebook.com/marketplace/item/1775030587015207/"));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe("login_wall");
    expect(body.error).toBe(ERROR_MESSAGE.login_wall);
    // The wall's title must never become a vessel name.
    expect(JSON.stringify(body)).not.toContain("Log in or sign up to view");
  });

  it("answers an expired Craigslist post with 404 expired, not blocked", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: CRAIGSLIST_EXPIRED_HTML,
        markdown: "This posting has expired.",
        title: "craigslist | about | help",
      }),
    );
    const res = await GET(
      req("https://seattle.craigslist.org/sno/boa/d/bothell-91-bayliner-trophy-2352-cuddy/7938625874.html"),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "expired", error: ERROR_MESSAGE.expired });
  });

  it("answers an upstream 404 page as expired", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: "<title>Page Not Found</title>",
        title: "Page Not Found",
        statusCode: 404,
      }),
    );
    const res = await GET(req("https://www.denisonyachtsales.com/yacht-listings/gone/1"));
    expect((await res.json()).code).toBe("expired");
  });

  it("still answers a bot-checked site with 502 blocked", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: '<title>Just a moment...</title><div id="cf-challenge-running"></div>',
        title: "Just a moment...",
      }),
    );
    const res = await GET(req("https://www.boattrader.com/boat/2018-lagoon-50-9727102/"));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: "blocked", error: ERROR_MESSAGE.blocked });
  });

  it("answers a site landing page with 422 not_listing", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: `<!doctype html><title>Google</title><body>${"<p>Search the web.</p>".repeat(40)}</body>`,
        markdown: "# Google\n\nSearch the web.",
        title: "Google",
      }),
    );
    const res = await GET(req("https://www.google.com/"));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "not_listing" });
  });

  it("does not call a healthy listing expired because its scripts mention 'page not found'", async () => {
    /* Classifying the whole HTML body meant an inlined i18n bundle or a
       hidden client-side error template condemned a live listing — and the
       archive fallback is deliberately skipped for "expired", so the visitor
       lost the scrape AND the archived copy of a boat that is still online. */
    const html = `<!doctype html><html><head><title>2018 Lagoon 50 for sale</title></head><body>
<h1>2018 Lagoon 50</h1><p>Seattle, WA</p><p>$750,000</p>
<table><tr><td>LOA</td><td>50 ft</td></tr><tr><td>Year</td><td>2018</td></tr></table>
<script>var i18n={notFound:"Page not found",expired:"This listing has expired"};</script>
${"<p>A thoroughly maintained catamaran with a documented history.</p>".repeat(12)}</body></html>`;
    onlyFirecrawl(() => firecrawlV2Response({ html, title: "2018 Lagoon 50 for sale" }));
    const res = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ year: 2018, priceNum: 750000 });
  });

  it("rejects an example.com page even when the model invents a Benetti", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: `<!doctype html><title>Example Domain</title><body><h1>Example Domain</h1>
<p>This domain is for use in illustrative examples in documents. You may use this domain in literature without prior coordination or asking for permission.</p></body>`,
        markdown: "# Example Domain\n\nThis domain is for use in illustrative examples in documents.",
        title: "Example Domain",
        json: {
          name: "2022 Benetti Oasis 40M",
          builder: "Benetti",
          model: "Oasis 40M",
          year: 2022,
          price: "$9,500,000",
          priceNum: 9500000,
          lengthFt: 131,
          beamFt: 28,
          engine: "2x MTU",
        },
      }),
    );
    const res = await GET(req("https://example.com/"));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body).toMatchObject({ code: "not_listing" });
    expect(body.error).toMatch(/not a single boat listing/i);
    expect(JSON.stringify(body)).not.toMatch(/Benetti|9,500,000|9500000/);
    expect(resolveYachtPhoto).not.toHaveBeenCalled();
  });

  it("rejects a Wikipedia-like article even when a year is printed in the prose", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: `<!doctype html><title>Motor yacht - Wikipedia</title><body>
<h1>Motor yacht</h1>
<p>A motor yacht is a vessel powered by engines rather than sails. The type became common after 1904, when small petrol engines were first fitted to private launches. This article describes the term. No vessel is offered for sale here.</p>
</body>`,
        markdown: "# Motor yacht\n\nA motor yacht is a vessel powered by engines rather than sails. The type became common after 1904. This article describes the term. No vessel is offered for sale here.",
        title: "Motor yacht - Wikipedia",
        json: {
          name: "Motor yacht",
          builder: "Benetti",
          year: 1904,
          price: "null",
          priceNum: null,
          lengthFt: 40,
          type: "Motor Yacht",
        },
      }),
    );
    const res = await GET(req("https://en.wikipedia.org/wiki/Motor_yacht"));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.code).toBe("not_listing");
    expect(JSON.stringify(body)).not.toMatch(/"price"\s*:\s*"null"/);
    expect(resolveYachtPhoto).not.toHaveBeenCalled();
  });

  it("rejects a brand inventory page as a list of boats", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: `<!doctype html><title>Viking Yachts for Sale | United Yacht</title><body>
<h1>Viking Yachts for Sale</h1>
<ul>
<li><a href="/used-yachts-for-sale/2022-viking-54--1111111">2022 Viking 54 — $2,100,000</a></li>
<li><a href="/used-yachts-for-sale/2020-viking-48--2222222">2020 Viking 48 — $1,450,000</a></li>
<li><a href="/used-yachts-for-sale/2018-viking-44--3333333">2018 Viking 44 — $890,000</a></li>
</ul></body>`,
        markdown: "# Viking Yachts for Sale\n\nBrowse our inventory.\n\n- 2022 Viking 54 — $2,100,000\n- 2020 Viking 48 — $1,450,000\n- 2018 Viking 44 — $890,000\n",
        title: "Viking Yachts for Sale | United Yacht",
        json: { name: "2022 Viking 54", builder: "Viking", year: 2022, price: "$2,100,000", priceNum: 2100000, lengthFt: 54 },
      }),
    );
    const res = await GET(req("https://www.unitedyacht.com/used-yachts-for-sale/viking-yachts"));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "not_listing",
      error: "This is a list of boats, paste a single listing.",
    });
    expect(resolveYachtPhoto).not.toHaveBeenCalled();
  });

  it("returns a null price and a Price on Request label when a real listing has no number", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown: "# 2018 Lagoon 50\n\nSeattle, WA\n\n| Spec | Value |\n| LOA | 50 ft |\n| Year | 2018 |\n| Price | Price on Request |\n",
        title: "2018 Lagoon 50",
        json: { name: "2018 Lagoon 50", builder: "Lagoon", year: 2018, price: "Price on Request", priceNum: 9500000, lengthFt: 50 },
      }),
    );
    const res = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.price).toBeNull();
    expect(body.priceNum).toBeNull();
    expect(body.priceLabel).toBe("Price on Request");
    expect(body.listingStatus).toBe("active");
  });

  it("refuses a 'recently sold' index page instead of carding it", async () => {
    /* The sold override set priceNum 0, and 0 passed the not-a-listing
       guard's null filter — so an index page with no length, year or engine
       claimed one identifying fact and was rendered as a card. */
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: `<!doctype html><title>Recently Sold Yachts | Denison</title><body>${"<p>Recently sold boats from our brokerage.</p>".repeat(40)}</body>`,
        markdown: "# Recently Sold Yachts\n\nRecently sold listings from our team.",
        title: "Recently Sold Yachts | Denison",
      }),
    );
    const res = await GET(req("https://www.denisonyachtsales.com/recently-sold/"));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "not_listing" });
  });

  it("never emits a raw exception string as the visitor-facing error", async () => {
    onlyFirecrawl(() => {
      throw new TypeError("Failed to construct 'URL': Invalid URL");
    });
    const res = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    const body = await res.json();
    expect(body.error).not.toContain("Failed to construct");
    expect(Object.values(ERROR_MESSAGE)).toContain(body.error);
    expect(typeof body.code).toBe("string");
  });
});

/* ---------------- A5: sold + Denison parsing ---------------- */

describe("A5 sold detection and Denison parsing", () => {
  async function denison() {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: DENISON_HTML,
        markdown: DENISON_MARKDOWN,
        title: "2018 Azimut 55S | Denison Yachting",
      }),
    );
    const res = await GET(req(DENISON));
    expect(res.status).toBe(200);
    return res.json();
  }

  it("never presents a sold boat's last price as an asking price", async () => {
    const body = await denison();
    expect(body.listingStatus).toBe("sold");
    expect(body.price).toBe("Sold");
    expect(body.priceNum).toBe(0);
    // The old figure is preserved, but not as money on the table.
    expect(body.lastAskingPrice).toBe("$1,190,000");
  });

  it("does not read generator hours as engine hours", async () => {
    const body = await denison();
    expect(body.engineHours).toBeNull();
  });

  it("drops engine hours the Firecrawl JSON extract copied from a generator line", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown:
          "# 2018 Azimut 55S\n\nFort Lauderdale, Florida\n\nLOA: 55 ft\nYear: 2018\nPrice: $1,190,000\n- Cummins Onan generator 21.5 kW - 1052 hours\n",
        title: "2018 Azimut 55S",
        json: {
          name: "2018 Azimut 55S",
          year: 2018,
          lengthFt: 55,
          price: "$1,190,000",
          priceNum: 1190000,
          engineHours: 1052,
        },
      }),
    );
    const res = await GET(req(DENISON));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.engineHours).toBeNull();
    expect(body.priceNum).toBe(1190000);
  });

  it("also drops that generator figure when the screenshot read returns it", async () => {
    vi.mocked(extractWithVision).mockResolvedValueOnce({ engineHours: 1052 } as never);
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown: "# 2018 Azimut 55S\n\nLOA: 55 ft\nYear: 2018\nPrice: $1,190,000\n- Cummins Onan generator 21.5 kW - 1052 hours\n",
        title: "2018 Azimut 55S",
        screenshot: "https://cdn.firecrawl.dev/screenshot.png",
        json: { name: "2018 Azimut 55S", year: 2018, lengthFt: 55, price: "$1,190,000", priceNum: 1190000, engineHours: 1052 },
      }),
    );
    const body = await (await GET(req(DENISON))).json();
    expect(body.engineHours).toBeNull();
  });

  it("keeps JSON engine hours when the page states that figure for the engines too", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown:
          "# 2018 Azimut 55S\n\nLOA: 55 ft\nYear: 2018\nPrice: $1,190,000\nEngine Hours: 1,052\n- Cummins Onan generator 21.5 kW - 1052 hours\n",
        title: "2018 Azimut 55S",
        json: { name: "2018 Azimut 55S", year: 2018, lengthFt: 55, price: "$1,190,000", priceNum: 1190000, engineHours: 1052 },
      }),
    );
    const body = await (await GET(req(DENISON))).json();
    expect(body.engineHours).toBe(1052);
  });

  it("falls back to the real engine hours after rejecting the generator figure", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown:
          "# 2018 Azimut 55S\n\nLOA: 55 ft\nYear: 2018\nPrice: $1,190,000\nEngine Hours: 1,340\n- Cummins Onan generator 21.5 kW - 1052 hours\n",
        title: "2018 Azimut 55S",
        json: { name: "2018 Azimut 55S", year: 2018, lengthFt: 55, price: "$1,190,000", priceNum: 1190000, engineHours: 1052 },
      }),
    );
    const body = await (await GET(req(DENISON))).json();
    expect(body.engineHours).toBe(1340);
  });

  it("still reports real engine hours when the page lists both kinds", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown:
          "# 2018 Azimut 55S\n\nFort Lauderdale, Florida\n\nLOA: 55 ft\nYear: 2018\nPrice: $1,190,000\nEngine Hours: 1,340\nGenerator Hours: 1,052\n",
        title: "2018 Azimut 55S",
      }),
    );
    const res = await GET(
      req("https://www.denisonyachtsales.com/yacht-listings/55-Azimut-55s-Fort-Lauderdale-Florida/7230991"),
    );
    const body = await res.json();
    // The propulsion figure, not the genset's, and not nothing.
    expect(body.engineHours).toBe(1340);
  });

  it("does not read generator hours as engine hours through attribute-laden spec cells", async () => {
    /* The mask used to run on raw HTML, where class attributes between the
       label cell and the value cell pushed the figure out of its reach — so
       the genset number still leaked through on real-world markup. */
    const html = `<!doctype html><html><head><title>2018 Azimut 55S</title></head><body>
<h1>2018 Azimut 55S</h1><p>Fort Lauderdale, Florida</p>
<table><tr><td class="spec-label">Length Overall</td><td class="spec-value">55 ft</td></tr>
<tr><td class="spec-label">Generator Hours</td><td class="spec-value">1,052</td></tr>
<tr><td class="spec-label">Asking Price</td><td class="spec-value">$1,190,000</td></tr></table>
${"<p>A well-maintained vessel with a documented service history.</p>".repeat(12)}</body></html>`;
    onlyFirecrawl(() => firecrawlV2Response({ html, title: "2018 Azimut 55S" }));
    const res = await GET(req(DENISON));
    expect((await res.json()).engineHours).toBeNull();
  });

  it("reads the beam and the location that were on the page all along", async () => {
    const body = await denison();
    expect(body.beamFt).toBeCloseTo(15.4, 1);
    expect(body.location).toContain("Fort Lauderdale");
  });

  it("also zeroes a sold price arriving from the official inventory feed", async () => {
    /* The feed knows the status but only reports it as a flag and still
       hands back the price — the same fault by a second route. */
    vi.mocked(fetchBoatsGroupListing).mockResolvedValue({
      data: {
        name: "2018 Azimut 55S", builder: "Azimut", year: 2018,
        price: "$1,190,000", priceNum: 1190000, imageUrl: null,
        flags: ["Listing status: Sold"],
      },
      photos: [],
    } as never);
    const res = await GET(req("https://www.yachtworld.com/yacht/2018-azimut-55s-7230991/"));
    expect(await res.json()).toMatchObject({
      listingStatus: "sold",
      price: "Sold",
      priceNum: 0,
      lastAskingPrice: "$1,190,000",
    });
  });

  it("leaves an Active feed listing's price alone", async () => {
    vi.mocked(fetchBoatsGroupListing).mockResolvedValue({
      data: {
        name: "2018 Lagoon 50", builder: "Lagoon", year: 2018,
        price: "$750,000", priceNum: 750000, imageUrl: null,
        flags: ["Imported from the Boats Group inventory API. Review listing details before sharing."],
      },
      photos: [],
    } as never);
    const res = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    expect(await res.json()).toMatchObject({
      listingStatus: "active",
      price: "$750,000",
      priceNum: 750000,
    });
  });

  it("leaves a live listing's price and status alone", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({ markdown: LIVE_LISTING_MARKDOWN, title: "2018 Lagoon 50" }),
    );
    const res = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    const body = await res.json();
    expect(body.listingStatus).toBe("active");
    expect(body.priceNum).toBe(750000);
    expect(body.lastAskingPrice).toBeUndefined();
  });
});

/* ---------------- A4: estimatedFields ---------------- */

describe("A4 estimatedFields", () => {
  it("does not publish builder-profile numbers the page never stated", async () => {
    /* The audit's United Yacht card: the page states a price and a year, and
       every spec below came from the Viking profile keyed off the
       model-derived 54 ft. Those numbers are not on the page, so they are
       N/A. Length inferred from the model number, and the profile type, can
       still be labelled estimates. */
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown: "# 2024 Viking 54 Convertible\n\nPrice: $2,100,000\n\nYear: 2024\n",
        title: "2024 Viking 54 Convertible",
      }),
    );
    const res = await GET(
      req("https://www.unitedyacht.com/used-yachts-for-sale/2024-Viking-54-54-Convertible-NOMAD--9694602"),
    );
    const body = await res.json();
    expect(body.year).toBe(2024);
    expect(body.beamFt).toBeNull();
    expect(body.maxSpeed).toBeNull();
    expect(body.cabins).toBeNull();
    expect(body.guests).toBeNull();
    expect(body.range).toBeNull();
    expect(body.engine).toBeNull();
    const estimated: string[] = body.estimatedFields ?? [];
    for (const key of ["beam", "maxSpeed", "cabins", "guests", "range", "engine"]) {
      expect(estimated).not.toContain(key);
    }
  });

  it("does not label values the listing itself stated", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({ markdown: LIVE_LISTING_MARKDOWN, title: "2018 Lagoon 50" }),
    );
    const res = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    const body = await res.json();
    const estimated: string[] = body.estimatedFields ?? [];
    // The page states beam, speed, cabins and engine outright.
    expect(estimated).not.toContain("beam");
    expect(estimated).not.toContain("maxSpeed");
    expect(estimated).not.toContain("cabins");
    expect(estimated).not.toContain("engine");
  });
});

/* ---------------- A2: no junk values ---------------- */

describe("A2 junk values never reach the payload", () => {
  it('never emits location "false"/"true"/"null" or year 0', async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown: LIVE_LISTING_MARKDOWN,
        title: "2018 Lagoon 50",
        json: {
          name: "2018 Lagoon 50",
          builder: "Lagoon",
          // Exactly what Facebook Marketplace produced.
          location: "false",
          year: 0,
          lengthFt: 50,
          priceNum: 750000,
          price: "$750,000",
        },
      }),
    );
    const res = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    const body = await res.json();
    expect(body.location).not.toBe("false");
    expect(["false", "true", "null", "undefined"]).not.toContain(body.location);
    expect(body.year).not.toBe(0);
  });
});

/* ---------------- A6: our own listings ---------------- */

describe("A6 Gray Yachts' own listings", () => {
  it("answers /fleet/<slug> from our own fleet data without any fetch", async () => {
    const vessel = vessels.find((v) => v.slug)!;
    const res = await GET(req(`https://grayyachts.com/fleet/${vessel.slug}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.name).toBe(vessel.name);
    expect(body.source).toBe("Gray Yachts");
    expect(body.location).toBe(vessel.location);
    expect(body.name).not.toBe("Hostinger Horizons");
    // No self-fetch, and no upstream feed call either.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers the www host the same way", async () => {
    const vessel = vessels.find((v) => v.slug)!;
    const res = await GET(req(`https://www.grayyachts.com/fleet/${vessel.slug}`));
    expect((await res.json()).name).toBe(vessel.name);
  });

  it("answers an unknown slug of ours with not_listing", async () => {
    const res = await GET(req("https://grayyachts.com/fleet/no-such-boat"));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "not_listing" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses our other pages rather than self-fetching the deployed shell", async () => {
    /* Self-fetching ANY page of ours returns the shell, so these were still
       importable as a nameless card — the "Hostinger Horizons" bug one
       character away from the slug path. */
    for (const own of [
      "https://grayyachts.com/fleet",
      "https://grayyachts.com/",
      "https://www.grayyachts.com/listings/poulsbo.pdf",
      // Case drift: /fleet/Poulsbo 404s on the real site.
      "https://grayyachts.com/fleet/Poulsbo",
    ]) {
      const res = await GET(req(own));
      expect(res.status, own).toBe(422);
      expect((await res.json()).code, own).toBe("not_listing");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/* ---------------- archive replay ---------------- */

describe("archived-listing replay", () => {
  it("stamps a listingStatus on an archived record that predates the field", async () => {
    /* The archive is the one producer that never ran the sold override, so a
       record captured while the boat was for sale replayed with its full
       asking price and no status at all — the compare tool would award it a
       "(lower)" badge, and a client branching on the field would see neither
       active nor sold. */
    vi.mocked(capturedYacht).mockResolvedValue({
      name: "2018 Azimut 55S",
      price: "$1,190,000",
      priceNum: 1190000,
      flags: ["Imported from an archived copy."],
    } as never);
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: '<title>Just a moment...</title><div id="cf-challenge-running"></div>',
        title: "Just a moment...",
      }),
    );
    const res = await GET(req("https://www.denisonyachtsales.com/yacht-listings/x/1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      name: "2018 Azimut 55S",
      listingStatus: "active",
    });
  });
});

/* ---------------- A7: hardening ---------------- */

describe("A7 input hardening", () => {
  it("rejects an IPv6 ULA that the old block list let through", async () => {
    const res = await GET(req("https://[fd00::1]/x"));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "invalid_url" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects the other private ranges and non-http schemes", async () => {
    for (const bad of [
      "https://localhost/x",
      "https://127.0.0.1/x",
      "https://10.0.0.1/x",
      "https://192.168.1.1/x",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/x",
      "https://[fe80::1]/x",
      "https://host.internal/x",
    ]) {
      const res = await GET(req(bad));
      expect(res.status, bad).toBe(400);
      expect((await res.json()).code, bad).toBe("invalid_url");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires https", async () => {
    const res = await GET(req("http://example.com/boat"));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "invalid_url" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caps the listing URL length", async () => {
    const res = await GET(req(`https://www.yachtworld.com/yacht/${"a".repeat(2100)}`));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "invalid_url" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("normalises the cache key so extra query values cannot bypass the edge cache", async () => {
    const keys: string[] = [];
    const cache = {
      match: vi.fn(async (k: Request) => { keys.push(k.url); return undefined; }),
      put: vi.fn(async () => {}),
    };
    vi.stubGlobal("caches", { default: cache });
    onlyFirecrawl(() =>
      firecrawlV2Response({ markdown: LIVE_LISTING_MARKDOWN, title: "2018 Lagoon 50" }),
    );
    const listing = "https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/";

    await GET(req(listing));
    await GET(req(listing, "&cb=12345&utm_source=x"));
    expect(keys).toHaveLength(2);
    // Same listing => same key, so a caller cannot mint fresh keys and make
    // every request pay Firecrawl + Claude.
    expect(keys[0]).toBe(keys[1]);

    // retry=1 is the one intentional bypass: it does not consult the cache.
    await GET(req(listing, "&retry=1"));
    expect(keys).toHaveLength(2);

    // refresh=1 is the other bypass.
    await GET(req(listing, "&refresh=1"));
    expect(keys).toHaveLength(2);
  });

  it("uses one cache key for www and the apex host, ignoring tracking params and hash", async () => {
    const keys: string[] = [];
    vi.stubGlobal("caches", {
      default: {
        match: vi.fn(async (k: Request) => { keys.push(k.url); return undefined; }),
        put: vi.fn(async () => {}),
      },
    });
    onlyFirecrawl(() =>
      firecrawlV2Response({ markdown: LIVE_LISTING_MARKDOWN, title: "2018 Lagoon 50" }),
    );
    await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    await GET(req("https://yachtworld.com/yacht/2018-lagoon-50-9727102/?utm_source=x&fbclid=abc#photos"));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).not.toContain("www.");
    expect(keys[0]).not.toContain("utm_source");
    expect(keys[0]).not.toContain("fbclid");
  });

  it("serves a fresh cached scrape and re-scrapes one older than 24h", async () => {
    const fresh = new Response(JSON.stringify({ name: "Fresh Name", price: "$10", priceNum: 10 }), {
      headers: { "content-type": "application/json", [SCRAPED_AT_HEADER]: new Date().toISOString() },
    });
    const stale = new Response(JSON.stringify({ name: "Stale Name", price: "$9", priceNum: 9 }), {
      headers: {
        "content-type": "application/json",
        [SCRAPED_AT_HEADER]: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
      },
    });
    expect(cachedScrapeIsFresh(fresh.headers)).toBe(true);
    expect(cachedScrapeIsFresh(stale.headers)).toBe(false);

    const store = new Map<string, Response>();
    store.set("stale", stale);
    vi.stubGlobal("caches", {
      default: {
        match: vi.fn(async () => store.get("current")),
        put: vi.fn(async (_key: Request, res: Response) => { store.set("current", res); }),
      },
    });

    store.set("current", fresh);
    onlyFirecrawl(() => { throw new Error("fresh cache must not scrape"); });
    const hit = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    expect(await hit.json()).toMatchObject({ name: "Fresh Name", price: "$10" });

    store.set("current", stale);
    onlyFirecrawl(() =>
      firecrawlV2Response({ markdown: LIVE_LISTING_MARKDOWN, title: "2018 Lagoon 50" }),
    );
    const missed = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/"));
    expect(missed.status).toBe(200);
    const refreshed = await missed.json();
    expect(refreshed.name).not.toBe("Stale Name");
    expect(refreshed.priceNum).toBe(750000);
    expect(missed.headers.get(SCRAPED_AT_HEADER)).toBeTruthy();

    store.set("current", fresh);
    const forced = await GET(req("https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/", "&refresh=1"));
    expect((await forced.json()).priceNum).toBe(750000);
  });
});

/* ---------------- A8: slug names ---------------- */

describe("A8 slug-derived names", () => {
  it("does not repeat adjacent tokens or trail year+location into the model", async () => {
    // Only the URL slug is available: every fetch strategy fails.
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown: "# 2024 Viking 54 Convertible\n\nPrice: $2,100,000\n\nLOA: 54 ft\n",
        title: "2024 Viking 54 Convertible",
      }),
    );
    const res = await GET(
      req("https://www.unitedyacht.com/used-yachts-for-sale/2024-Viking-54-54-Convertible-NOMAD--9694602"),
    );
    const body = await res.json();
    // "2024 Viking 54 54 Convertible Nomad" reached production.
    expect(body.name).not.toMatch(/\b(\w+)\s+\1\b/i);
    expect(body.model ?? "").not.toMatch(/\b(\w+)\s+\1\b/i);
    expect(body.model ?? "").not.toMatch(/Fort Lauderdale/i);
  });
});

/* ---------------- Live import accuracy (saved page text, no Firecrawl) ---------------- */

/** boats.com 2000 Nordhavn 46. The model year, rounded beam, amp-as-hp, and invented speed/range are the live misses. */
const NORDHAVN_PAGE = `# 2000 Nordhavn 46

Seattle, WA

| Year | 2000 |
| LOA | 46 ft |
| Beam | 15 ft 5 in |
| Engine Make | Lugger |
| Engine Model | 668D |
| Total Power | 105 hp |
| Alternator | 160-amp |
| Price | $449,000 |
`;

/** boats.com 1988 Catalina 34. The beam cell is not on the same line as its label. Cabins are not stated. */
const CATALINA_MARKDOWN = `# 1988 Catalina 34

| Year | 1988 |
| LOA | 34 ft |
| Beam |
| 11 ft 9 in |
| Price | $29,500 |
`;

const CATALINA_HTML = `<!doctype html><html><head><title>1988 Catalina 34 | boats.com</title></head><body>
<h1>1988 Catalina 34</h1>
<div class="spec-label">Beam</div><div class="spec-value">11 ft 9 in</div>
<p>Asking price $29,500. A Catalina 34 in Seattle.</p>
${"<p>Well kept sailboat with a documented history and a recent survey.</p>".repeat(8)}
</body></html>`;

/** YachtWorld 2016 Sea Ray L590. The page states these specs; a made-up range must not survive. */
const SEARAY_PAGE = `# 2016 Sea Ray L590 Fly

| Year | 2016 |
| LOA | 59 ft |
| Beam | 16 ft |
| Max Speed | 30 knots |
| Cabins | 3 |
| Sleeps | 8 |
| Engine | 2x Cummins QSM11 715 hp |
| Price | $890,000 |
`;

/** YachtWorld 2001 J/105. Cabins and guests are not on the page. */
const J105_PAGE = `# 2001 J Boats J/105

| Year | 2001 |
| LOA | 34.5 ft |
| Beam | 11 ft |
| Engine | Yanmar 3GM30F 27 hp |
| Price | $59,000 |
`;

describe("import accuracy against saved page text", () => {
  it("uses the Nordhavn URL and spec table instead of the model year, beam, horsepower, speed, and range", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown: NORDHAVN_PAGE,
        title: "2000 Nordhavn 46 for sale | boats.com",
        json: {
          name: "2001 Nordhavn 46",
          builder: "Nordhavn",
          model: "46",
          year: 2001,
          lengthFt: 46,
          beamFt: 15,
          maxSpeed: 7,
          range: 2000,
          engine: "Lugger 668D 160hp",
          price: "$449,000",
          priceNum: 449000,
        },
      }),
    );
    const res = await GET(req("https://www.boats.com/power-boats/2000-nordhavn-46-10001500/"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.year).toBe(2000);
    expect(body.name).toMatch(/^2000\b/);
    expect(body.beamFt).toBeCloseTo(15 + 5 / 12, 4);
    expect(body.engine).toMatch(/Lugger/);
    expect(body.engine).toMatch(/668D/);
    expect(body.engine).toMatch(/105/);
    expect(body.engine).not.toMatch(/160/);
    expect(body.maxSpeed).toBeNull();
    expect(body.range).toBeNull();
  });

  it("reads a Catalina beam split across a table row and drops cabins the listing does not state", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        html: CATALINA_HTML,
        markdown: CATALINA_MARKDOWN,
        title: "1988 Catalina 34 | boats.com",
        json: {
          name: "1988 Catalina 34",
          builder: "Catalina",
          model: "34",
          year: 1989,
          lengthFt: 34,
          beamFt: 20,
          cabins: 3,
          price: "$29,500",
          priceNum: 29500,
        },
      }),
    );
    const res = await GET(req("https://www.boats.com/sailing-boats/1988-catalina-34-8803412/"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.year).toBe(1988);
    expect(body.beamFt).toBeCloseTo(11 + 9 / 12, 4);
    expect(body.cabins).toBeNull();
  });

  it("keeps a Sea Ray's stated specs and drops a range the page does not have", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown: SEARAY_PAGE,
        title: "2016 Sea Ray L590 Fly",
        json: {
          name: "2016 Sea Ray L590 Fly",
          builder: "Sea Ray",
          year: 2016,
          lengthFt: 59,
          beamFt: 16,
          maxSpeed: 30,
          cabins: 3,
          guests: 8,
          range: 900,
          engine: "2x Cummins QSM11 715 hp",
          price: "$890,000",
          priceNum: 890000,
        },
      }),
    );
    const res = await GET(req("https://www.yachtworld.com/yacht/2016-sea-ray-l590-fly-9727103/"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.year).toBe(2016);
    expect(body.beamFt).toBe(16);
    expect(body.maxSpeed).toBe(30);
    expect(body.cabins).toBe(3);
    expect(body.guests).toBe(8);
    expect(body.engine).toMatch(/Cummins/);
    expect(body.engine).toMatch(/715/);
    expect(body.range).toBeNull();
  });

  it("drops J/105 cabins and guests the listing does not state, and keeps Sleeps N", async () => {
    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown: J105_PAGE,
        title: "2001 J Boats J/105",
        json: {
          name: "2001 J/105",
          builder: "J Boats",
          year: 2001,
          lengthFt: 34.5,
          beamFt: 11,
          cabins: 1,
          guests: 5,
          engine: "Yanmar 3GM30F 27 hp",
          price: "$59,000",
          priceNum: 59000,
        },
      }),
    );
    const missing = await (await GET(req("https://www.yachtworld.com/yacht/2001-j-105-5551212/"))).json();
    expect(missing.year).toBe(2001);
    expect(missing.cabins).toBeNull();
    expect(missing.guests).toBeNull();
    expect(missing.beamFt).toBe(11);
    expect(missing.engine).toMatch(/Yanmar/);

    onlyFirecrawl(() =>
      firecrawlV2Response({
        markdown: `${J105_PAGE}\nSleeps 5\n`,
        title: "2001 J Boats J/105",
        json: {
          name: "2001 J/105",
          builder: "J Boats",
          year: 2001,
          lengthFt: 34.5,
          beamFt: 11,
          cabins: 1,
          guests: 5,
          engine: "Yanmar 3GM30F 27 hp",
          price: "$59,000",
          priceNum: 59000,
        },
      }),
    );
    const sleeps = await (await GET(req("https://www.yachtworld.com/yacht/2001-j-105-5551213/"))).json();
    expect(sleeps.guests).toBe(5);
    expect(sleeps.cabins).toBeNull();
  });
});
