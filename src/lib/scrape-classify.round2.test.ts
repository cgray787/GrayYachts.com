import { describe, expect, it } from "vitest";
import { cleanLocation, loginWallPage, maskGeneratorHours } from "./scrape-classify";

// SE-91 round 2: regressions found by re-running the audit against a local build.
describe("SE-91 round 2 audit regressions", () => {
  it("treats the direct-fetch Facebook title 'Log into Facebook' as a login wall", () => {
    expect(loginWallPage("Log into Facebook")).toBe(true);
    expect(loginWallPage("Facebook - log in or sign up")).toBe(true);
    expect(loginWallPage("2018 Azimut 55S for sale")).toBe(false);
  });

  it("rejects CSS/markup leaking into a location", () => {
    expect(cleanLocation("focus-ring-outline-link:2px auto var(--focus-ring-blue)")).toBeNull();
    expect(cleanLocation("a{color:red}")).toBeNull();
    expect(cleanLocation("Fort Lauderdale, FL, US")).toBe("Fort Lauderdale, FL, US");
    expect(cleanLocation("Anacortes, WA")).toBe("Anacortes, WA");
  });

  it("masks 'generator 21.5 kW - 1052 hours' (Denison) so it is not read as engine hours", () => {
    const line = "- Cummins Onan generator 21.5 kW - 1052 hours";
    const masked = maskGeneratorHours(line);
    expect(masked).not.toMatch(/1052/);
    expect(masked.length).toBe(line.length);
  });

  it("does not mask real engine hours that share a line with a generator mention", () => {
    const line = "Twin Volvo IPS with Onan generator, engine hours 1,340";
    expect(maskGeneratorHours(line)).toMatch(/1,340/);
    expect(maskGeneratorHours("Engine Hours: 1,340\nGenerator Hours: 1,052")).toMatch(/1,340/);
  });
});
