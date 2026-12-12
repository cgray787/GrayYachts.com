/**
 * Saved listing pages in __fixtures__/. No live network.
 * The mocked verifier says every field is "not stated". Stated specs must survive.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { fetchBoatsGroupListing } from "@/lib/boats-group-api";
import { capturedYacht } from "@/lib/captured-yacht";
import { jev } from "@/lib/jev";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { GET } from "./route";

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
vi.mock("@/lib/jev", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jev")>();
  const silent = { choice: "silent", confidence: 0.97 };
  return {
    ...actual,
    jev: vi.fn(async () => ({
      model: "mock-verifier",
      usage: { input_tokens: 0, output_tokens: 0 },
      answers: {
        identity: silent,
        year: silent,
        length_ft: silent,
        beam_ft: silent,
        max_speed_kn: silent,
        cabins: silent,
        engine: silent,
        range_nm: silent,
      },
    })),
    jevAvailable: () => true,
  };
});

const fixture = (name: string) =>
  readFileSync(path.join(process.cwd(), "src/app/api/scrape-yacht/__fixtures__", name), "utf8");

/** Wrong on every field. The page, not this extract, has to win. */
const POISON = {
  name: "Not This Boat",
  builder: "Fantasy",
  model: "999",
  year: 1999,
  lengthFt: 99,
  beamFt: 4,
  maxSpeed: 40,
  range: 3000,
  cabins: 9,
  guests: 20,
  engine: "2x Fantasy 999 hp",
  engineHours: 12,
};

function firecrawl(markdown: string, title: string, html?: string) {
  return Response.json({
    success: true,
    data: {
      html: html ?? `<html><head><title>${title}</title></head><body><pre>${markdown}</pre></body></html>`,
      markdown,
      json: POISON,
      screenshot: null,
      metadata: { title, ogImage: null, statusCode: 200 },
    },
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = "test-key-not-a-real-secret";
  vi.mocked(getCloudflareContext).mockResolvedValue({
    env: { RATE_LIMITER: fakeLimiterNamespace() },
  } as never);
  vi.mocked(fetchBoatsGroupListing).mockResolvedValue(null as never);
  vi.mocked(capturedYacht).mockResolvedValue(null as never);
  fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (!url.includes("api.firecrawl.dev")) return new Response("nope", { status: 503 });
    return new Response("unconfigured", { status: 500 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  delete process.env.FIRECRAWL_API_KEY;
});

function req(listing: string) {
  return new NextRequest(`https://grayyachts.com/api/scrape-yacht?url=${encodeURIComponent(listing)}`, {
    headers: { "cf-connecting-ip": "203.0.113.9" },
  });
}

async function importListing(url: string, markdown: string, title: string, html?: string) {
  fetchMock.mockImplementation(async (input: unknown) => {
    if (String(input).includes("api.firecrawl.dev")) return firecrawl(markdown, title, html);
    return new Response("nope", { status: 503 });
  });
  const res = await GET(req(url));
  expect(res.status).toBe(200);
  expect(vi.mocked(jev)).toHaveBeenCalled();
  return res.json();
}

describe("saved listings survive a verifier that says nothing is stated", () => {
  it("YachtWorld 2016 Sea Ray L590 Fly", async () => {
    const body = await importListing(
      "https://www.yachtworld.com/yacht/2016-sea-ray-l590-fly-10219106/",
      fixture("yachtworld-2016-sea-ray-l590-fly.md"),
      "2016 Sea Ray L590 Fly Motor Yachts for sale - YachtWorld",
    );
    expect(body.year).toBe(2016);
    expect(body.lengthFt).toBe(59);
    expect(body.beamFt).toBe(16);
    expect(body.engine).toBe("3x Cummins QSC 8.3");
    expect(body.engineHours).toBe(396);
    expect(body.priceNum).toBe(1050000);
    expect(body.price).toMatch(/1,?050,?000/);
    expect(body.location).toMatch(/Warwick/i);
    expect(body.location).toMatch(/Rhode Island|\bRI\b/);
    expect(body.cabins).toBe(3);
    expect(body.maxSpeed).toBeNull();
    expect(body.range).toBeNull();
  });

  it("YachtWorld 2001 J/105", async () => {
    const body = await importListing(
      "https://www.yachtworld.com/yacht/2001-j-boats-j105-10254953/",
      fixture("yachtworld-2001-j-boats-j105.md"),
      "2001 J Boats J/105 Daysailer for sale - YachtWorld",
    );
    expect(body.year).toBe(2001);
    expect(body.lengthFt).toBe(34.5);
    expect(body.beamFt).toBe(11);
    expect(body.engine).toBe("Yanmar 2GM 20F 20 hp");
    expect(body.engineHours).toBeNull();
    expect(body.cabins).toBeNull();
    expect(body.guests).toBeNull();
    expect(body.priceNum).toBe(60000);
    expect(body.maxSpeed).toBeNull();
    expect(body.range).toBeNull();
  });

  it("boats.com 2000 Nordhavn 46", async () => {
    const body = await importListing(
      "https://www.boats.com/power-boats/2000-nordhavn-46-10001500/",
      fixture("boats-com-2000-nordhavn-46.md"),
      "2000 Nordhavn 46, Seward Alaska - boats.com",
      fixture("boats-com-2000-nordhavn-46.specs.html"),
    );
    expect(body.year).toBe(2000);
    expect(body.lengthFt).toBe(46);
    expect(body.beamFt).toBeCloseTo(15 + 5 / 12, 4);
    expect(body.engine).toMatch(/Lugger/);
    expect(body.engine).toMatch(/668D/);
    expect(body.engine).toMatch(/105/);
    expect(body.engine).not.toMatch(/160/);
    expect(body.engineHours).toBe(8953);
    expect(body.maxSpeed).toBeNull();
    expect(body.range).toBeNull();
    expect(body.priceNum).toBe(429000);
  });

  it("boats.com 1988 Catalina 34", async () => {
    const body = await importListing(
      "https://www.boats.com/sailing-boats/1988-catalina-34-10222983/",
      fixture("boats-com-1988-catalina-34.md"),
      "1988 Catalina 34, Falmouth Maine - boats.com",
    );
    expect(body.year).toBe(1988);
    expect(body.lengthFt).toBe(34);
    expect(body.beamFt).toBeCloseTo(11 + 9 / 12, 4);
    expect(body.engine).toBe("Universal M-25 XP 23 hp");
    expect(body.guests).toBe(7);
    expect(body.cabins).toBeNull();
    expect(body.engineHours).toBeNull();
    expect(body.maxSpeed).toBeNull();
    expect(body.range).toBeNull();
    expect(body.priceNum).toBe(25000);
    expect(body.approx).toBeUndefined();
  });
});

describe("live boats.com pages that arrived without a spec table", () => {
  function liveExtract(name: string) {
    const saved = JSON.parse(fixture(name)) as { data: { json: Record<string, unknown> } };
    return saved.data.json;
  }

  async function importLive(url: string, stem: string, title: string) {
    const markdown = fixture(`${stem}.live-20261212.md`);
    const html = fixture(`${stem}.live-20261212.html`);
    const json = liveExtract(`${stem}.live-20261212.response.json`);
    fetchMock.mockImplementation(async (input: unknown) => {
      if (String(input).includes("api.firecrawl.dev")) {
        return Response.json({
          success: true,
          data: {
            html,
            markdown,
            json,
            screenshot: null,
            metadata: { title, ogImage: null, statusCode: 200 },
          },
        });
      }
      return new Response("nope", { status: 503 });
    });
    const res = await GET(req(url));
    expect(res.status).toBe(200);
    expect(vi.mocked(jev)).toHaveBeenCalled();
    return res.json();
  }

  it("boats.com 2000 Nordhavn 46 without Boat Details", async () => {
    const body = await importLive(
      "https://www.boats.com/power-boats/2000-nordhavn-46-10001500/",
      "boats-com-2000-nordhavn-46",
      "2000 Nordhavn 46, Seward Alaska - boats.com",
    );
    expect(body.year).toBe(2000);
    expect(body.lengthFt).toBe(46);
    expect(body.approx).toContain("length");
    expect(body.engine).toMatch(/Lugger/);
    expect(body.engine).toMatch(/668D/);
    expect(body.engine).not.toMatch(/Yanmar|wing/i);
    expect(body.engineHours).toBe(8953);
    expect(body.beamFt).toBeNull();
    expect(body.maxSpeed).toBeNull();
    expect(body.range).toBeNull();
  });

  it("boats.com 1988 Catalina 34 without Boat Details", async () => {
    const body = await importLive(
      "https://www.boats.com/sailing-boats/1988-catalina-34-10222983/",
      "boats-com-1988-catalina-34",
      "1988 Catalina 34, Falmouth Maine - boats.com",
    );
    expect(body.year).toBe(1988);
    expect(body.lengthFt).toBe(34);
    expect(body.approx).toContain("length");
    expect(body.engine).toBe("Universal M-25 XP 23 hp");
    expect(body.guests).toBe(7);
    expect(body.cabins).toBeNull();
    expect(body.engineHours).toBeNull();
    expect(body.beamFt).toBeNull();
    expect(body.maxSpeed).toBeNull();
    expect(body.range).toBeNull();
  });
});
