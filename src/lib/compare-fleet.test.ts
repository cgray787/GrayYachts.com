import { describe, expect, it } from "vitest";
import { directListingPhoto } from "./yacht-catalog";
import {
  FLEET_PICKER_IN_OTHER_SLOT,
  fleetPickerRows,
  isPublishedFleetSlug,
  listingFromFleetSlug,
} from "./compare-fleet";

describe("fleet picker disabled state", () => {
  const boats = [
    { slug: "journey", name: "M/V Journey", price: "$200,000", image: "/listings/journey/hero.jpg" },
    { slug: "blue-pearl", name: "M/Y Blue Pearl", price: "$139,999", image: "/listings/blue-pearl/hero.jpg" },
    { name: "Unlisted", price: "$1", image: "/missing.jpg" },
  ];

  it("greys out only the boat already in the other slot", () => {
    const rows = fleetPickerRows(boats, "journey");
    expect(rows.map((row) => [row.slug, row.disabled])).toEqual([
      ["journey", true],
      ["blue-pearl", false],
    ]);
    expect(FLEET_PICKER_IN_OTHER_SLOT).toBe("In other slot");
  });

  it("leaves every row selectable when the other slot is empty or not a fleet boat", () => {
    expect(fleetPickerRows(boats, null).every((row) => !row.disabled)).toBe(true);
    expect(fleetPickerRows(boats, "not-in-the-list").every((row) => !row.disabled)).toBe(true);
  });

  it("renders an unpriced boat as Price on Request", () => {
    const [row] = fleetPickerRows(
      [{ slug: "quiet", name: "Quiet Ask", price: "", image: "/quiet.jpg" }],
      null,
    );
    expect(row.price).toBe("Price on Request");
    expect(row.disabled).toBe(false);
  });
});

describe("listingFromFleetSlug", () => {
  it("builds Journey from the published fleet record", () => {
    expect(isPublishedFleetSlug("journey")).toBe(true);
    const listing = listingFromFleetSlug("journey");
    expect(listing).not.toBeNull();
    expect(listing).toMatchObject({
      name: "M/V Journey",
      price: "$200,000",
      source: "Gray Yachts",
      url: "https://grayyachts.com/fleet/journey",
      listingStatus: "active",
    });
    expect(listing!.priceNum).toBe(200000);
    expect(listing!.imageUrl).toBe("/listings/journey/hero.jpg");
    expect(directListingPhoto(listing!.imageUrl)).toBe("/listings/journey/hero.jpg");
  });

  it("ignores unknown and case-mismatched slugs", () => {
    expect(listingFromFleetSlug("not-a-boat")).toBeNull();
    expect(listingFromFleetSlug("Journey")).toBeNull();
    expect(isPublishedFleetSlug("Journey")).toBe(false);
  });
});
