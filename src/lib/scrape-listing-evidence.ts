/**
 * Decide whether a fetched page is one boat for sale.
 *
 * The model extract is not evidence. example.com came back as a 2022 Benetti
 * because the prompt's example was treated as a fact, and Wikipedia's "Motor
 * yacht" article came back as a vessel with the price string "null". A page
 * counts only when the year, price, or make we would publish is printed in
 * the page itself, and the page also looks like a listing.
 */

/** Same cap the compare form enforces before it calls the API. */
export const MAX_LISTING_URL_LENGTH = 2048;

/** Visitor-facing rejection for a brand or inventory index. */
export const BOAT_LIST_MESSAGE =
  "This is a list of boats, paste a single listing.";

/** A URL that names one marketplace listing, not a search or brand index. */
export function isMarketplaceListingUrl(url: string): boolean {
  return [
    // /yacht/<slug> is the first path segment on YachtWorld, not a later one.
    /yachtworld\.com\/[^?#]*yacht\/[^/?#]*\d{4,}/i,
    /boattrader\.com\/[^?#]*boat\/[^/?#]*\d{4,}/i,
    /boats\.com\/[^?#]*\d{5,}/i,
    /unitedyacht\.com\/[^?#]*\d{5,}/i,
    /denisonyachtsales\.com\/yacht-listings\/.+\/\d{4,}/i,
    /facebook\.com\/marketplace\/item\/\d+/i,
    /craigslist\.org\/[^?#]*\/boa\//i,
  ].some((re) => re.test(url));
}

const SEARCH_SIGNALS = [
  /search\s+results/i,
  /showing\s+\d+\s+(?:of|results|listings)/i,
  /\d+\s+(?:results|listings|matches)\s+found/i,
  /sort\s+by[:\s]/i,
  /filter\s+by[:\s]/i,
  /refine\s+your\s+search/i,
  /no\s+(?:results|listings)\s+(?:found|match)/i,
  /view\s+\d+\s+more\s+(?:boats|listings)/i,
];

/**
 * A brand or inventory index: United Yacht's Viking page, a boats-for-sale
 * root, a recently-sold grid. A URL that already names one listing is not
 * an index, even when the page links to similar boats.
 */
export function isBoatListPage(url: string, text: string): boolean {
  if (isMarketplaceListingUrl(url)) return false;
  let path = "/";
  try {
    path = new URL(url).pathname.replace(/\/+$/, "") || "/";
  } catch {
    return false;
  }
  const indexPath =
    /\/(?:used-yachts-for-sale|yachts-for-sale|boats-for-sale|yacht-brands?|brands|inventory|browse|search|recently-sold)(?:\/(?![^/]*\d{5,})[^/]+)?$/i.test(
      path,
    );
  if (indexPath) return true;
  const head = text.slice(0, 4000);
  const searchHits = SEARCH_SIGNALS.reduce((n, re) => n + (re.test(head) ? 1 : 0), 0);
  if (searchHits >= 2) return true;
  const prices = head.match(/\$\s*\d{1,3}(?:,\d{3})+/g) ?? [];
  const unique = new Set(prices.map((p) => p.replace(/\s+/g, "")));
  if (
    unique.size >= 3 &&
    /\b(?:for sale|inventory|our (?:yachts|boats)|browse our|yachts for sale|boats for sale)\b/i.test(
      head,
    )
  ) {
    return true;
  }
  return false;
}

function escapeReg(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function priceInText(text: string, priceNum: number): boolean {
  if (!Number.isFinite(priceNum) || priceNum <= 0) return false;
  const digits = String(Math.round(priceNum));
  if (digits.length < 3) return false;
  const commas = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (text.includes(commas)) return true;
  return new RegExp(`(?<![\\d])${digits}(?![\\d])`).test(text);
}

function makeInText(text: string, builder: string): boolean {
  const cleaned = builder.trim();
  if (cleaned.length < 3) return false;
  if (new RegExp(`\\b${escapeReg(cleaned)}\\b`, "i").test(text)) return true;
  const token = cleaned.split(/\s+/)[0] ?? "";
  if (token.length < 4) return false;
  return new RegExp(`\\b${escapeReg(token)}\\b`, "i").test(text);
}

/** Asking price, LOA, a listing id, or a marketplace listing URL. */
export function hasListingSignal(url: string, text: string): boolean {
  if (isMarketplaceListingUrl(url)) return true;
  if (/\b(?:asking\s+price|price\s+on\s+request|offered\s+at)\b/i.test(text)) return true;
  if (/\b(?:asking\s+)?price\b[^.\n]{0,48}\$\s*[\d,]+/i.test(text)) return true;
  if (/\$\s*[\d,]{4,}[^.\n]{0,48}\b(?:asking|price|obo)\b/i.test(text)) return true;
  if (/\b(?:LOA|length\s+overall)\b/i.test(text)) return true;
  if (/\b(?:listing|stock)\s*(?:id|#|number|no\.?)\s*[:#]?\s*[A-Z0-9-]{4,}/i.test(text)) return true;
  return false;
}

export interface ListingEvidenceInput {
  url: string;
  /** Visible page text and HTML, not the model extract. */
  text: string;
  year: number | null;
  priceNum: number | null;
  builder: string | null;
}

/**
 * True when this page is one listing: a listing signal, and at least one of
 * the year, price, or make is printed in the source. Model output that the
 * page never stated does not count.
 */
export function sourceBacksListing(input: ListingEvidenceInput): boolean {
  if (!input.text || !input.text.trim()) return false;
  if (isBoatListPage(input.url, input.text)) return false;
  if (!hasListingSignal(input.url, input.text)) return false;
  const yearOk =
    typeof input.year === "number" &&
    input.year >= 1950 &&
    new RegExp(`\\b${input.year}\\b`).test(input.text);
  const priceOk =
    typeof input.priceNum === "number" && priceInText(input.text, input.priceNum);
  const makeOk = !!input.builder && makeInText(input.text, input.builder);
  return yearOk || priceOk || makeOk;
}

const JUNK_PRICE =
  /^(?:null|undefined|none|n\/?a|nan|false|true|unknown|not specified|not listed|-+|—+)$/i;
const POR_PRICE =
  /^(?:price\s+on\s+request|por|poa|call\s+for\s+price|contact\s+(?:us\s+)?for\s+price|please\s+(?:call|inquire)|inquire)$/i;

/**
 * A missing asking price is null, never the string "null" or "".
 * `priceLabel` is "Price on Request" only in that case. A real figure keeps
 * its display string. Sold handling is applied by the caller after this.
 */
export function normalizeAskingPrice(
  price: string | null | undefined,
  priceNum: number | null | undefined,
): { price: string | null; priceNum: number | null; priceLabel?: string } {
  const raw = typeof price === "string" ? price.trim() : "";
  // "Price on Request" wins over a number the model guessed beside it.
  if (POR_PRICE.test(raw)) {
    return { price: null, priceNum: null, priceLabel: "Price on Request" };
  }
  const num =
    typeof priceNum === "number" && Number.isFinite(priceNum) && priceNum > 0
      ? priceNum
      : null;
  let text = !raw || JUNK_PRICE.test(raw) ? "" : raw;
  if (num === null) {
    return { price: null, priceNum: null, priceLabel: "Price on Request" };
  }
  if (!text) text = `$${num.toLocaleString("en-US")}`;
  return { price: text, priceNum: num };
}
