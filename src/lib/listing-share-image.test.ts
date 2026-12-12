import { describe, expect, it } from "vitest";
import {
  isGenericShareImage,
  isNonListingPage,
  repeatedOnNonListingPages,
} from "./listing-share-image";

describe("isGenericShareImage", () => {
  it("rejects site-wide share and logo URLs, including the known marketplace cards", () => {
    for (const url of [
      "https://www.yachtworld.com/assets/yachtworld-logo-c.svg",
      "https://www.boattrader.com/static/social-card.jpg",
      "https://www.boattrader.com/assets/boattrader-logo.png",
      "https://www.boats.com/images/og-default.png",
      "https://www.boats.com/images/boats-logo.png",
      "https://cdn.example/brand/share.jpg",
      "https://www.unitedyacht.com/wp-content/themes/asnet-core-theme/assets/images-min/united-used-brand-contact.webp",
      "https://www.craigslist.org/images/peace.jpg",
      "https://www.craigslist.org/images/craigslist_logo.png",
    ]) {
      expect(isGenericShareImage(url), url).toBe(true);
    }
  });

  it("keeps a listing photo on the marketplace image CDNs", () => {
    for (const url of [
      "https://images.yachtworld.com/resize/1/83/8483452_20230101.jpg",
      "https://images.boattrader.com/resize/1/2/photo.jpg",
      "https://images.boats.com/resize/photo.jpg",
      "https://images.craigslist.org/00S0S_abc_600x450.jpg",
      "https://www.unitedyacht.com/wp-content/uploads/2024/05/viking-54.jpg",
      "https://cdn.broker.com/yacht-hero.jpg",
    ]) {
      expect(isGenericShareImage(url), url).toBe(false);
    }
  });
});

describe("repeatedOnNonListingPages", () => {
  const card = "https://cdn.example/cards/site.jpg";
  const listing = "https://broker.example/yacht/123";

  it("treats an og:image reused by the homepage as the site share card", () => {
    expect(isNonListingPage("https://broker.example/")).toBe(true);
    expect(isNonListingPage("https://www.yachtworld.com/en/")).toBe(true);
    expect(isNonListingPage("https://www.unitedyacht.com/yachts-for-sale/")).toBe(true);
    expect(isNonListingPage(listing)).toBe(false);
    expect(repeatedOnNonListingPages(card, listing, [
      { url: "https://broker.example/", html: `<meta property="og:image" content="${card}">` },
    ])).toBe(true);
  });

  it("does not treat a photo that only appears on the listing as site-wide", () => {
    const photo = "https://cdn.example/boats/hero.jpg";
    expect(repeatedOnNonListingPages(photo, listing, [
      { url: listing, html: `<meta property="og:image" content="${photo}">` },
    ])).toBe(false);
    expect(repeatedOnNonListingPages(photo, listing, [])).toBe(false);
  });
});
