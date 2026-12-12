/**
 * Connor's fleet, as the compare page needs it: picker rows and a catalog
 * listing built from the same own-fleet record the scrape route returns.
 * No network.
 */
import { vessels } from "@/lib/fleet";
import { ownFleetListing } from "@/lib/scrape-own-fleet";
import { directListingPhoto, displayPrice, listingFromScrapeResult, type YachtListing } from "@/lib/yacht-catalog";

export const FLEET_PICKER_IN_OTHER_SLOT = "In other slot";

export interface FleetPickerBoat {
  slug?: string;
  name: string;
  price: string;
  image: string;
}

export interface FleetPickerRow {
  slug: string;
  name: string;
  price: string;
  image: string;
  /** The boat already sitting in the other compare slot. */
  disabled: boolean;
}

export function isPublishedFleetSlug(slug: string): boolean {
  return vessels.some((vessel) => vessel.slug === slug);
}

export function fleetListingUrl(slug: string): string {
  return `https://grayyachts.com/fleet/${slug}`;
}

/** Catalog listing for one published fleet boat, or null when the slug is not ours. */
export function listingFromFleetSlug(slug: string): YachtListing | null {
  if (!isPublishedFleetSlug(slug)) return null;
  const url = fleetListingUrl(slug);
  const own = ownFleetListing(url);
  if (!own?.found) return null;
  const listing = listingFromScrapeResult(own.record, url);
  // The picker and the comparison card share the local listing file.
  // The absolute URL on the scrape record is what the archive would fetch.
  const photo = directListingPhoto(vessels.find((vessel) => vessel.slug === slug)?.image);
  if (photo) listing.imageUrl = photo;
  return listing;
}

export function publishedFleetSlugFromUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const match = /^\/fleet\/([^/]+)\/?$/.exec(decodeURIComponent(parsed.pathname));
  if (!match) return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== "grayyachts.com" && host !== "www.grayyachts.com") return null;
  return isPublishedFleetSlug(match[1]) ? match[1] : null;
}

/**
 * One row per published boat. The slug already chosen in the other slot is
 * disabled so the visitor cannot compare a boat with itself.
 */
export function fleetPickerRows(boats: readonly FleetPickerBoat[], otherSlug: string | null): FleetPickerRow[] {
  const rows: FleetPickerRow[] = [];
  for (const boat of boats) {
    if (!boat.slug) continue;
    rows.push({
      slug: boat.slug,
      name: boat.name,
      price: displayPrice(boat.price),
      image: boat.image,
      disabled: otherSlug != null && boat.slug === otherSlug,
    });
  }
  return rows;
}

export function fleetPickerChoices(otherSlug: string | null): FleetPickerRow[] {
  return fleetPickerRows(vessels, otherSlug);
}
