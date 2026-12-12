import { describe, expect, it } from "vitest";
import { classifyPageProblem } from "./scrape-classify";
import { blockedListingPage, listingPageTitle, normalizePhotoUrl, photosFromHtml } from "./yacht-photo-candidates";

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

describe("site-wide share images", () => {
  it("skips a marketplace share card and keeps the next listing photo", () => {
    const listing = "https://seattle.craigslist.org/sno/boa/d/boat/1.html";
    expect(photosFromHtml(
      '<meta property="og:image" content="https://www.craigslist.org/images/peace.jpg">'
        + '<meta name="twitter:image" content="https://images.craigslist.org/00a0a_boat_600x450.jpg">',
      listing,
    )).toEqual(["https://images.craigslist.org/00a0a_boat_600x450.jpg"]);

    expect(photosFromHtml(
      '<meta property="og:image" content="https://www.boattrader.com/static/social-card.jpg">'
        + '<script type="application/ld+json">{"image":"https://images.boattrader.com/resize/1/2/photo.jpg"}</script>',
      "https://www.boattrader.com/boat/2018-lagoon-50-9727102/",
    )).toEqual(["https://images.boattrader.com/resize/1/2/photo.jpg"]);

    expect(photosFromHtml(
      '<meta property="og:image" content="https://www.yachtworld.com/assets/yachtworld-logo-c.svg">'
        + '<meta property="og:image" content="https://images.yachtworld.com/resize/1/83/boat.jpg">',
      "https://www.yachtworld.com/yacht/2018-lagoon-50-9727102/",
    )).toEqual(["https://images.yachtworld.com/resize/1/83/boat.jpg"]);
  });

  it("drops an og:image that is the same card the homepage uses, and keeps the gallery photo", () => {
    const card = "https://cdn.example/cards/site.jpg";
    const html = `<meta property="og:image" content="${card}"><img class="gallery" src="/boat.jpg">`;
    expect(photosFromHtml(html, listing)).toEqual([
      card,
      "https://broker.example/boat.jpg",
    ]);
    expect(photosFromHtml(html, listing, [
      { url: "https://broker.example/", html: `<meta property="og:image" content="${card}">` },
    ])).toEqual(["https://broker.example/boat.jpg"]);
    expect(normalizePhotoUrl("https://www.unitedyacht.com/wp-content/uploads/2024/05/viking-54.jpg", listing))
      .toBe("https://www.unitedyacht.com/wp-content/uploads/2024/05/viking-54.jpg");
    expect(normalizePhotoUrl("https://www.craigslist.org/images/peace.jpg", listing)).toBeNull();
  });
});

describe("listingPageTitle", () => {
  it("reads a title tag, a Jina 'Title:' line, or falls back to the opening text", () => {
    expect(listingPageTitle("<title> 2018 Azimut 55S </title>")).toBe(" 2018 Azimut 55S ");
    expect(listingPageTitle("Title: 2018 Azimut 55S\nBeam: 15 ft")).toBe("2018 Azimut 55S");
    expect(listingPageTitle("no title here")).toBe("no title here");
  });
});
