import { getCloudflareContext } from "@opennextjs/cloudflare";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VALUATION_ESTIMATE_LIMIT } from "@/lib/rate-limit";
import { fakeLimiterNamespace } from "@/test/limiter-namespace";
import { POST } from "./route";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: vi.fn() }));

const url = "https://grayyachts.com/api/valuation/estimate";
const validBody = { brand: "Cobalt", year_make_model: "2016 Cobalt 343", location: "Seattle, WA", length: "Under 40'" };

function post(body: unknown) {
  return POST(new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }));
}

let ns: ReturnType<typeof fakeLimiterNamespace>;
beforeEach(() => {
  ns = fakeLimiterNamespace();
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: { RATE_LIMITER: ns } } as never);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("400s on bad JSON", async () => {
  const res = await post("{not json");
  expect(res.status).toBe(400);
});

it("400s on bad input (year_make_model too short, location too short, brand/length too long)", async () => {
  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "test-token");
  expect((await post({ ...validBody, year_make_model: "2" })).status).toBe(400);
  expect((await post({ ...validBody, location: "S" })).status).toBe(400);
  expect((await post({ ...validBody, brand: "x".repeat(121) })).status).toBe(400);
  expect((await post({ ...validBody, length: "x".repeat(61) })).status).toBe(400);
});

it("honeypot returns 200 personal without calling fetch", async () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  const res = await post({ ...validBody, hp: "bot filled this" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "personal", reason: "unavailable" });
  expect(fetchSpy).not.toHaveBeenCalled();
});

it("is inert (200 personal/unavailable) when VALUATION_ESTIMATE_URL or TOKEN is unset", async () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);

  vi.stubEnv("VALUATION_ESTIMATE_URL", "");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "");
  expect(await (await post(validBody)).json()).toEqual({ status: "personal", reason: "unavailable" });

  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "");
  expect(await (await post(validBody)).json()).toEqual({ status: "personal", reason: "unavailable" });

  expect(fetchSpy).not.toHaveBeenCalled();
});

it("sends the bearer token upstream and never echoes it back", async () => {
  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "super-secret-token");
  const fetchSpy = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ status: "personal", reason: "too_few_comps" }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchSpy);

  const res = await post(validBody);
  const [calledUrl, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  expect(calledUrl).toBe("https://command.graycapital.org/api/internal/valuation-estimate");
  expect((init.headers as Record<string, string>).Authorization).toBe("Bearer super-secret-token");
  expect(init.signal).toBeInstanceOf(AbortSignal);
  const sentBody = JSON.parse(init.body as string);
  expect(sentBody).toEqual({ brand: "Cobalt", year_make_model: "2016 Cobalt 343", location: "Seattle, WA", length: "Under 40'" });

  const text = await res.text();
  expect(text).not.toContain("super-secret-token");
});

it("passes through a valid upstream range, stripping unwhitelisted keys", async () => {
  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "test-token");
  const upstream = {
    status: "range",
    subject: { year: "2016", make: "Cobalt", model: "343", label: "2016 Cobalt 343" },
    count: 6,
    low: 128000,
    high: 142000,
    median: 135000,
    rows: [
      // Extra, non-whitelisted keys on an otherwise clean row: dropping them
      // is the whitelist's job, separate from the banned-text row filter
      // (covered below), so this row should survive with just those keys gone.
      { year: "2017", model: "Cobalt 343", region: "Pacific Northwest", askUsd: 139900, listingUrl: "https://example.com/listing", brokerage: "Example Yacht Sales" },
      { year: "2015", model: "Cobalt 343", region: "Pacific Northwest", askUsd: 129000 },
      { year: "2018", model: "Cobalt 343", region: "West Coast", askUsd: 136900 },
    ],
    observedThrough: "2026-12-01",
    source: "internal-db",
    debug: { queryMs: 42 },
  };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(upstream), { status: 200 })));

  const res = await post(validBody);
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(JSON.stringify(body)).toBe(JSON.stringify({
    status: "range",
    subject: { year: "2016", make: "Cobalt", model: "343", label: "2016 Cobalt 343" },
    count: 6,
    low: 128000,
    high: 142000,
    median: 135000,
    rows: [
      { year: "2017", model: "Cobalt 343", region: "Pacific Northwest", askUsd: 139900 },
      { year: "2015", model: "Cobalt 343", region: "Pacific Northwest", askUsd: 129000 },
      { year: "2018", model: "Cobalt 343", region: "West Coast", askUsd: 136900 },
    ],
    observedThrough: "2026-12-01",
  }));
  expect(body.rows[0].listingUrl).toBeUndefined();
  expect(body.rows[0].brokerage).toBeUndefined();
  expect(body.source).toBeUndefined();
  expect(body.debug).toBeUndefined();
});

it.each([
  ["count below 3", { count: 2, low: 100000, high: 110000, median: 105000 }],
  ["ratio above 3", { count: 5, low: 50000, high: 200000, median: 100000 }],
  ["median outside the range", { count: 5, low: 100000, high: 110000, median: 120000 }],
  ["negative low", { count: 5, low: -1000, high: 110000, median: 50000 }],
])("falls back to personal/range_not_sensible on an invalid range (%s)", async (_label, overrides) => {
  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "test-token");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ status: "range", rows: [], ...overrides }), { status: 200 }),
  ));

  const res = await post(validBody);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "personal", reason: "range_not_sensible" });
});

it.each([
  ["jeff brown", "Jeff Brown Yachts"],
  ["jby", "JBY Listings"],
  ["broker", "Example Broker Group"],
  ["a url", "https://example.com/listing"],
])("drops a comparable row whose text matches a banned pattern (%s)", async (_label, bannedText) => {
  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "test-token");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
    status: "range",
    count: 4,
    low: 100000,
    high: 110000,
    median: 105000,
    rows: [
      { year: "2017", model: bannedText, region: "Pacific Northwest", askUsd: 105000 },
      { year: "2018", model: "Clean Comp", region: "West Coast", askUsd: 106000 },
    ],
  }), { status: 200 })));

  const res = await post(validBody);
  const body = await res.json();
  expect(body.status).toBe("range");
  expect(body.rows).toHaveLength(1);
  expect(body.rows[0].model).toBe("Clean Comp");
});

it("falls back to personal on upstream timeout", async () => {
  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "test-token");
  const abortError = new DOMException("The operation was aborted", "AbortError");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abortError));

  const res = await post(validBody);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "personal", reason: "unavailable" });
});

it("falls back to personal on a non-2xx upstream response", async () => {
  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "test-token");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));

  const res = await post(validBody);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "personal", reason: "unavailable" });
});

it("falls back to personal on non-JSON upstream body", async () => {
  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "test-token");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("not json", { status: 200 })));

  const res = await post(validBody);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ status: "personal", reason: "unavailable" });
});

it("passes through a well-formed upstream personal reason", async () => {
  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "test-token");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ status: "personal", reason: "unresolved_subject" }), { status: 200 }),
  ));

  const res = await post(validBody);
  expect(await res.json()).toEqual({ status: "personal", reason: "unresolved_subject" });
});

it(`rate limits after ${VALUATION_ESTIMATE_LIMIT.limit} requests per IP per window with a 429`, async () => {
  vi.stubEnv("VALUATION_ESTIMATE_URL", "https://command.graycapital.org/api/internal/valuation-estimate");
  vi.stubEnv("VALUATION_ESTIMATE_TOKEN", "test-token");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ status: "personal", reason: "too_few_comps" }), { status: 200 }),
  ));
  await ns.seed(`${VALUATION_ESTIMATE_LIMIT.prefix}:203.0.113.9`, VALUATION_ESTIMATE_LIMIT.limit, VALUATION_ESTIMATE_LIMIT.limit, VALUATION_ESTIMATE_LIMIT.windowS);

  const res = await POST(new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
    body: JSON.stringify(validBody),
  }));
  expect(res.status).toBe(429);
  expect(await res.json()).toMatchObject({ ok: false, code: "rate_limited" });
});
