/**
 * Marketplace og:image / twitter:image values that are the site's share
 * card or logo, not a photo of the boat on the listing.
 *
 * A hit is dropped and the next listing-photo candidate is used.
 */

/** Path tokens that mark a site-wide share card. Query strings are ignored. */
const SHARE_PATH_RE =
  /(?:^|[^a-z0-9])(?:logo|og-default|og_default|share|social|default|brand)(?:[^a-z0-9]|$)/i;

/**
 * Images these marketplaces use on pages that are not one boat (home,
 * search, about, the site chrome). Listing photos live on the image CDNs
 * (images.yachtworld.com, images.boattrader.com, images.boats.com,
 * images.craigslist.org, boatsgroup resize paths) and are not listed here.
 *
 * Craigslist's peace mark does not contain logo/share/default, so the path
 * heuristic alone would keep it.
 */
const KNOWN_GENERIC_SHARE_RE: readonly RegExp[] = [
  /yachtworld\.com\/assets\/yachtworld-logo/i,
  /boattrader\.com\/[^?\s]*(?:boattrader[-_]?logo|bt[-_]logo)/i,
  /boats\.com\/[^?\s]*boats[-_]?logo/i,
  /unitedyacht\.com\/wp-content\/themes\/[^?\s]*brand/i,
  /(?:www\.)?craigslist\.org\/images\/(?:peace|craigslist)/i,
];

const NON_LISTING_PATH =
  /^\/(?:about|search|research|contact|login|sign-in|boats-for-sale|yachts-for-sale|for-sale)(?:\/|$)/i;

export type SitePage = { url: string; html: string };

function imagePath(raw: string): string {
  try {
    return new URL(raw, "https://listing.invalid").pathname;
  } catch {
    return raw.split("?")[0] ?? raw;
  }
}

/** True when this URL is a site-wide share card or logo, not a listing photo. */
export function isGenericShareImage(raw: string | null | undefined): boolean {
  if (!raw) return false;
  if (SHARE_PATH_RE.test(imagePath(raw))) return true;
  return KNOWN_GENERIC_SHARE_RE.some((pattern) => pattern.test(raw));
}

function canonicalShareUrl(raw: string, base: string): string | null {
  try {
    const url = new URL(raw, base);
    url.hash = "";
    url.search = "";
    return url.href.toLowerCase();
  } catch {
    return null;
  }
}

/** A homepage, search, or other page that is not one vessel listing. */
export function isNonListingPage(pageUrl: string): boolean {
  try {
    const path = new URL(pageUrl).pathname.replace(/\/+$/, "") || "/";
    if (path === "/" || /^\/[a-z]{2}(?:-[a-z]{2})?$/i.test(path)) return true;
    return NON_LISTING_PATH.test(path + "/");
  } catch {
    return false;
  }
}

/** og:image and twitter:image URLs declared in a page. */
export function shareImageUrls(html: string): string[] {
  const found: string[] = [];
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    if (!/(?:property|name)=["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["']/i.test(tag)) continue;
    const content = /content=["']([^"']+)["']/i.exec(tag)?.[1];
    if (content && !found.includes(content)) found.push(content);
  }
  return found;
}

/**
 * True when this exact image is the og/twitter image of a non-listing page
 * on the same site — the marketplace reused its site-wide share card.
 */
export function repeatedOnNonListingPages(
  imageUrl: string,
  listingUrl: string,
  pages: readonly SitePage[],
): boolean {
  const needle = canonicalShareUrl(imageUrl, listingUrl);
  if (!needle || pages.length === 0) return false;
  return pages.some((page) => {
    if (!isNonListingPage(page.url)) return false;
    return shareImageUrls(page.html).some((img) => canonicalShareUrl(img, page.url) === needle);
  });
}
