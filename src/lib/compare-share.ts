import { MAX_LISTING_URL_LENGTH } from "@/lib/scrape-listing-evidence";
import { assertPublicHttpUrl } from "@/lib/scrape-shared";
import { canonicalListingUrl } from "@/lib/yacht-photo-candidates";

/**
 * Share links for /compare. Pure: no storage, no network.
 *
 * Fleet boats use their public slug (`?a=journey&b=blue-pearl`). A screenshot
 * import uses the capture id the existing screenshot GET reloads. A Firecrawl
 * link import has no capture id; its canonical listing URL is the key the
 * existing scrape GET and the edge cache already use, so the share link
 * carries that URL and the compare page reloads it through
 * `GET /api/scrape-yacht?url=`.
 */

/** Shown when a filled slot cannot be represented in the share URL. */
export const IMPORTED_LISTING_SHARE_NOTE = "Imported listings can't be shared yet";

/**
 * Same shape as the screenshot-import GET. Version 4, RFC variant.
 * Uppercase hex is accepted and stored lowercase so it matches that route.
 */
const IMPORT_ID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

const OWN_HOSTS = new Set(["grayyachts.com", "www.grayyachts.com"]);

/** Longest token we will treat as a slug or capture id. */
const MAX_TOKEN_LENGTH = 64;

export interface ShareableListing {
  url: string;
  /** Present only when the catalog record already stored a capture id. */
  savedImportId?: string | null;
}

export interface CompareShareLink {
  /** Path plus query, always beginning with /compare. */
  path: string;
  /** Absolute URL for the clipboard. */
  href: string;
  /** Toast copy without the scheme, e.g. grayyachts.com/compare?a=journey. */
  label: string;
  omittedSlots: Array<"a" | "b">;
  note: string | null;
}

export type PreloadLoad =
  | { slot: "a" | "b"; kind: "fleet"; slug: string }
  | { slot: "a" | "b"; kind: "import"; id: string }
  | { slot: "a" | "b"; kind: "listing"; url: string };

export interface SharePreloadPlan {
  loads: PreloadLoad[];
  /** Non-empty tokens that are neither a known fleet slug nor a capture id. */
  ignored: string[];
  /** Both params named the same boat. One load, into slot a. */
  collapsedDuplicate: boolean;
}

/**
 * Fleet slug from a Gray Yachts listing URL, verbatim (not lowercased).
 * Mirrors `ownFleetSlug` so a share link only round-trips through boats the
 * fleet page itself would serve.
 */
export function fleetSlugFromListingUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!OWN_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  const match = /^\/fleet\/([^/]+)\/?$/.exec(decodeURIComponent(parsed.pathname));
  return match ? match[1] : null;
}

type Classified =
  | { kind: "empty" }
  | { kind: "ignore"; raw: string }
  | { kind: "fleet"; slug: string }
  | { kind: "import"; id: string }
  | { kind: "listing"; url: string };

/**
 * Canonical https listing URL the scrape GET already reloads. Own-site pages
 * are not listings (fleet boats use their slug). Private hosts are not either.
 */
export function reloadableListingUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = assertPublicHttpUrl(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "grayyachts.com") return null;
  let canonical: string;
  try {
    canonical = canonicalListingUrl(parsed.href);
  } catch {
    return null;
  }
  if (!canonical || canonical.length > MAX_LISTING_URL_LENGTH) return null;
  return canonical;
}

function classifyToken(value: string | null, isFleetSlug: (slug: string) => boolean): Classified {
  if (value == null) return { kind: "empty" };
  const trimmed = value.trim();
  if (!trimmed) return { kind: "empty" };
  if (trimmed.length <= MAX_TOKEN_LENGTH && isFleetSlug(trimmed)) return { kind: "fleet", slug: trimmed };
  if (IMPORT_ID.test(trimmed)) return { kind: "import", id: trimmed.toLowerCase() };
  const listing = reloadableListingUrl(trimmed);
  if (listing) return { kind: "listing", url: listing };
  return { kind: "ignore", raw: trimmed };
}

function tokenValue(token: Classified): string | null {
  if (token.kind === "fleet") return token.slug;
  if (token.kind === "import") return token.id;
  if (token.kind === "listing") return token.url;
  return null;
}

function listingToken(listing: ShareableListing, isFleetSlug: (slug: string) => boolean): string | null {
  const slug = fleetSlugFromListingUrl(listing.url);
  if (slug && isFleetSlug(slug)) return slug;
  const id = listing.savedImportId?.trim() ?? "";
  if (id && IMPORT_ID.test(id)) return id.toLowerCase();
  return reloadableListingUrl(listing.url);
}

export function buildCompareShareLink(
  origin: string,
  slots: { a: ShareableListing | null; b: ShareableListing | null },
  isFleetSlug: (slug: string) => boolean,
): CompareShareLink {
  const params = new URLSearchParams();
  const omittedSlots: Array<"a" | "b"> = [];
  const left = slots.a ? listingToken(slots.a, isFleetSlug) : null;
  const right = slots.b ? listingToken(slots.b, isFleetSlug) : null;
  if (slots.a && !left) omittedSlots.push("a");
  if (slots.b && !right) omittedSlots.push("b");
  if (left) params.set("a", left);
  if (right) params.set("b", right);
  const query = params.toString();
  const path = query ? `/compare?${query}` : "/compare";
  const href = `${origin.replace(/\/$/, "")}${path}`;
  return {
    path,
    href,
    label: href.replace(/^https?:\/\//, ""),
    omittedSlots,
    note: omittedSlots.length > 0 ? IMPORTED_LISTING_SHARE_NOTE : null,
  };
}

export function parseCompareShareSearch(search: string): { a: string | null; b: string | null } {
  const query = search.startsWith("?") ? search.slice(1) : search.replace(/^[^?]*\?/, "");
  const params = new URLSearchParams(query);
  const read = (key: string) => {
    const value = params.get(key);
    if (value == null) return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  };
  return { a: read("a"), b: read("b") };
}

function toLoad(slot: "a" | "b", token: Classified): PreloadLoad | null {
  if (token.kind === "fleet") return { slot, kind: "fleet", slug: token.slug };
  if (token.kind === "import") return { slot, kind: "import", id: token.id };
  if (token.kind === "listing") return { slot, kind: "listing", url: token.url };
  return null;
}

/**
 * Which boats a /compare?a=&b= visit should load.
 * Unknown tokens are ignored. Identical a and b produce a single load.
 */
export function planSharePreload(
  query: { a: string | null; b: string | null },
  isFleetSlug: (slug: string) => boolean,
): SharePreloadPlan {
  const left = classifyToken(query.a, isFleetSlug);
  const right = classifyToken(query.b, isFleetSlug);
  const ignored = [left, right].flatMap((token) => (token.kind === "ignore" ? [token.raw] : []));
  const leftValue = tokenValue(left);
  const rightValue = tokenValue(right);
  const collapsedDuplicate = leftValue != null && leftValue === rightValue;
  const loads: PreloadLoad[] = [];
  const leftLoad = toLoad("a", left);
  if (leftLoad) loads.push(leftLoad);
  if (!collapsedDuplicate) {
    const rightLoad = toLoad("b", right);
    if (rightLoad) loads.push(rightLoad);
  }
  return { loads, ignored, collapsedDuplicate };
}

export interface PreloadAssignment<T extends { id: string; url: string }> {
  catalog: T[];
  leftId: string;
  rightId: string;
  appliedLeft: boolean;
  appliedRight: boolean;
}

/**
 * Drop resolved fleet boats into a catalog and point the slots at them.
 * A slug that resolves to null is skipped. The same URL already in the
 * catalog is reused. A duplicate pair clears the right slot.
 */
export function mergePreloadedFleet<T extends { id: string; url: string }>(input: {
  catalog: T[];
  leftId: string;
  rightId: string;
  plan: SharePreloadPlan;
  resolveFleet: (slug: string) => T | null;
  sameUrl: (a: string, b: string) => boolean;
}): PreloadAssignment<T> {
  const catalog = [...input.catalog];
  let leftId = input.leftId;
  let rightId = input.rightId;
  let appliedLeft = false;
  let appliedRight = false;

  for (const load of input.plan.loads) {
    if (load.kind !== "fleet") continue;
    const fresh = input.resolveFleet(load.slug);
    if (!fresh) continue;
    const existing = catalog.find((item) => input.sameUrl(item.url, fresh.url));
    const yacht = existing ?? fresh;
    if (!existing) catalog.push(yacht);
    if (load.slot === "a") {
      leftId = yacht.id;
      appliedLeft = true;
    } else {
      rightId = yacht.id;
      appliedRight = true;
    }
  }

  if (input.plan.collapsedDuplicate) {
    rightId = "";
    appliedRight = true;
  } else if (leftId && rightId && leftId === rightId) {
    // The slot the URL did not name is the one we clear, and it stays cleared
    // even if the page also has a saved slot id for it.
    if (appliedLeft && !appliedRight) {
      rightId = "";
      appliedRight = true;
    } else if (appliedRight && !appliedLeft) {
      leftId = "";
      appliedLeft = true;
    } else {
      rightId = "";
      appliedRight = true;
    }
  }

  return { catalog, leftId, rightId, appliedLeft, appliedRight };
}
