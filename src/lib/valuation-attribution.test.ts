import { describe, expect, it } from "vitest";
import { attributionFromBody, sanitizeAttributionValue, sanitizeLandingUrl } from "./valuation-attribution";

const VIDEO01 =
  "https://grayyachts.com/sell?utm_source=meta&utm_medium=paid_social&utm_campaign=seller_valuation_winter2026&utm_content=video01";

describe("sanitizeLandingUrl", () => {
  it("keeps the full sell landing URL including query tags", () => {
    expect(sanitizeLandingUrl(VIDEO01)).toBe(VIDEO01);
  });

  it("drops javascript, credentials, and non-URLs", () => {
    expect(sanitizeLandingUrl("javascript:alert(1)")).toBe("");
    expect(sanitizeLandingUrl("https://user:pass@grayyachts.com/sell")).toBe("");
    expect(sanitizeLandingUrl("not a url")).toBe("");
    expect(sanitizeLandingUrl({ href: VIDEO01 })).toBe("");
  });
});

describe("attributionFromBody", () => {
  it("stores video01 tags and landing_url from the Dec 22 test URL", () => {
    expect(
      attributionFromBody({
        utm_source: "meta",
        utm_medium: "paid_social",
        utm_campaign: "seller_valuation_winter2026",
        utm_content: "video01",
        landing_url: VIDEO01,
      }),
    ).toMatchObject({
      utm_source: "meta",
      utm_medium: "paid_social",
      utm_campaign: "seller_valuation_winter2026",
      utm_content: "video01",
      landing_url: VIDEO01,
      landing_page: VIDEO01,
    });
  });

  it("stores video03 the same way", () => {
    const landing =
      "https://grayyachts.com/sell?utm_source=meta&utm_medium=paid_social&utm_campaign=seller_valuation_winter2026&utm_content=video03";
    expect(attributionFromBody({ utm_content: "video03", landing_url: landing }).utm_content).toBe("video03");
  });

  it("copies landing_page onto landing_url for older quiz payloads", () => {
    expect(attributionFromBody({ landing_page: VIDEO01 })).toEqual({
      landing_page: VIDEO01,
      landing_url: VIDEO01,
    });
  });

  it("omits missing tags and never throws on junk", () => {
    expect(attributionFromBody({})).toEqual({});
    expect(
      attributionFromBody({
        utm_source: "",
        utm_content: { nested: true },
        fbclid: ["x"],
        landing_url: "javascript:alert(1)",
        gclid: "Cj0KCQjw-google-click",
      }),
    ).toEqual({ gclid: "Cj0KCQjw-google-click" });
  });

  it("clamps overlong tags instead of rejecting the lead", () => {
    const long = "v".repeat(500);
    expect(sanitizeAttributionValue("utm_content", long)).toHaveLength(200);
    expect(sanitizeAttributionValue("gclid", "g".repeat(800))).toHaveLength(500);
  });
});
