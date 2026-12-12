import { afterEach, describe, expect, it, vi } from "vitest";
import { FIRECRAWL_SCRAPE_URL, heroImageFor } from "./scrape-providers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Firecrawl v2 in the hero-image provider chain", () => {
  it("calls the v2 endpoint, never v1", async () => {
    expect(FIRECRAWL_SCRAPE_URL).toBe("https://api.firecrawl.dev/v2/scrape");

    vi.stubEnv("FIRECRAWL_API_KEY", "test-key-not-a-real-secret");
    // Typed as (url, init) so the recorded calls carry the request body.
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async (url) =>
        url.includes("firecrawl")
          ? Response.json({
              success: true,
              data: { metadata: { ogImage: "https://cdn.broker.com/yacht-hero.jpg" } },
            })
          : new Response("unavailable", { status: 503 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const hero = await heroImageFor("https://broker.com/yacht/2018-azimut-55s");
    expect(hero).toEqual({
      imageUrl: "https://cdn.broker.com/yacht-hero.jpg",
      provider: "firecrawl-og",
    });

    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("firecrawl"));
    expect(call![0]).toBe("https://api.firecrawl.dev/v2/scrape");
    expect(String(call![0])).not.toContain("/v1/");
    expect(JSON.parse((call![1] as RequestInit).body as string)).toMatchObject({
      url: "https://broker.com/yacht/2018-azimut-55s",
      formats: ["html"],
    });
  });

  it("logs a non-ok Firecrawl status instead of swallowing it, and leaks no key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("FIRECRAWL_API_KEY", "test-key-not-a-real-secret");
    /* The v1 shutdown shape. Swallowed, this looked like "the listing simply
       has no photo" on every Firecrawl-dependent site at once. */
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("firecrawl")
          ? Response.json({ error: "This endpoint has been removed", code: "ENDPOINT_REMOVED" }, { status: 410 })
          : new Response("unavailable", { status: 503 }),
      ),
    );

    expect(await heroImageFor("https://broker.com/yacht/gone")).toBeNull();
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("410");
    expect(logged).toContain("Firecrawl");
    expect(logged).not.toContain("test-key-not-a-real-secret");
  });

  it("makes no Firecrawl call without a key", async () => {
    vi.stubEnv("FIRECRAWL_API_KEY", "");
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(
      async () => new Response("unavailable", { status: 503 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await heroImageFor("https://broker.com/yacht/x")).toBeNull();
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("firecrawl"))).toBe(false);
  });
});
