import { describe, expect, it } from "vitest";
import { classifyPageProblem } from "./scrape-classify";
import { blockedListingPage, listingPageTitle, photosFromHtml } from "./yacht-photo-candidates";

const listing = "https://broker.example/yacht/123";

describe("blockedListingPage", () => {
  it("still rejects every unusable page, so no photo is taken from one", () => {
    // Bot checks and WAF refusals (unchanged behaviour).
    expect(blockedListingPage("<title>Access Denied</title>")).toBe(true);
    expect(blockedListingPage("<title>Just a moment...</title>")).toBe(true);
    expect(blockedListingPage("<title>Attention Required!</title>")).toBe(true);
    expect(blockedListingPage("<title>Security check</title>")).toBe(true);
    expect(blockedListingPage("<title>403 Forbidden</title>")).toBe(true);
    expect(blockedListingPage("<title>Fine</title><div>cf-challenge</div>")).toBe(true);
    expect(blockedListingPage("<title>Fine</title>Target URL returned error 503")).toBe(true);
    // Removed / expired listings.
    expect(blockedListingPage("<title>Page Not Found</title>")).toBe(true);
    expect(blockedListingPage("<title>404 Not Found</title>")).toBe(true);
    expect(blockedListingPage("Title: This posting has expired")).toBe(true);
    // Login walls.
    expect(blockedListingPage("<title>Log in or sign up to view</title>")).toBe(true);
  });

  it("leaves a real listing page usable", () => {
    expect(blockedListingPage("<title>2018 Azimut 55S for sale</title>")).toBe(false);
    expect(
      photosFromHtml(
        '<title>2018 Azimut 55S</title><meta property="og:image" content="/boat.jpg">',
        listing,
      ),
    ).toEqual(["https://broker.example/boat.jpg"]);
  });

  it("takes no photo from an unusable page", () => {
    for (const html of [
      '<title>Access Denied</title><meta property="og:image" content="/error.jpg">',
      '<title>This posting has expired</title><meta property="og:image" content="/stale.jpg">',
      '<title>Log in or sign up to view</title><meta property="og:image" content="/wall.jpg">',
    ]) {
      expect(photosFromHtml(html, listing)).toEqual([]);
    }
  });

  it("no longer lumps expired and login-wall pages in with blocked ones", () => {
    /* The regex here used to decide WHY as well as WHETHER, so a visitor's
       own deleted Craigslist post was reported as the site blocking us.
       blockedListingPage still says "unusable"; the reason comes from
       classifyPageProblem. */
    expect(classifyPageProblem(listingPageTitle("<title>Page Not Found</title>"))).toBe("expired");
    expect(
      classifyPageProblem(listingPageTitle("<title>Log in or sign up to view</title>")),
    ).toBe("login_wall");
    expect(classifyPageProblem(listingPageTitle("<title>Access Denied</title>"))).toBe("blocked");
  });
});

describe("listingPageTitle", () => {
  it("reads a title tag, a Jina 'Title:' line, or falls back to the opening text", () => {
    expect(listingPageTitle("<title> 2018 Azimut 55S </title>")).toBe(" 2018 Azimut 55S ");
    expect(listingPageTitle("Title: 2018 Azimut 55S\nBeam: 15 ft")).toBe("2018 Azimut 55S");
    expect(listingPageTitle("no title here")).toBe("no title here");
  });
});
