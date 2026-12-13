/**
 * Shared yacht-catalog data + helpers used by both the
 * /catalog management page and the /compare
 * comparison page. Both pages persist into the same localStorage key, so
 * adding a yacht in one tab is immediately available in the other.
 */

import { formatFeetInches } from "@/lib/scrape-classify";
import { BOAT_LIST_MESSAGE, MAX_LISTING_URL_LENGTH } from "@/lib/scrape-listing-evidence";
import { canonicalListingUrl } from "@/lib/yacht-photo-candidates";

/** Longest listing URL the compare page will send. One cap, shared with the server. */
export { MAX_LISTING_URL_LENGTH };

/** Shown under the slot when a pasted link is longer than a real listing URL. */
export const LISTING_URL_TOO_LONG =
  "That link is too long to import. Paste the yacht listing page (2,048 characters or fewer).";

export interface YachtListing {
  id: string;
  source: string;
  sourceBadgeColor: string;
  name: string;
  builder: string;
  type: string;
  year: number;
  price: string;
  priceNum: number;
  length: string;
  lengthNum: number;
  beam: string;
  beamNum: number;
  maxSpeed: string;
  maxSpeedNum: number;
  cabins: string;
  cabinsNum: number;
  range: string;
  rangeNum: number;
  location: string;
  engine: string;
  engineHours: string;
  engineHoursNum: number;
  url: string;
  gradient: string;
  imageUrl: string | null;
  /** Server-flagged sanity issues (length mismatch, implausible range, etc.). */
  flags?: string[];
  confidence?: "high" | "medium" | "low";
  /** User has explicitly confirmed the values are accurate. */
  verified?: boolean;
  /** Field paths the user manually edited; never overwritten by a re-scrape. */
  edited?: string[];
  /**
   * Keys of fields whose value did NOT come from the listing itself (builder
   * estimates, length/model inference, defaults, or the generic spec
   * database). Rendered with an "Estimate" badge and excluded from winner
   * highlighting — a guess should never look like data the listing stated.
   */
  estimatedFields?: string[];
  /**
   * Fields kept when the listing page had no spec table (model-name length,
   * a beam that agrees with the extract). The compare card marks these
   * "approx." A stated spec is never included.
   */
  approx?: string[];
  /** "sold" when the listing says the boat is sold / sale pending / off market. */
  listingStatus?: "active" | "sold";
  /** The prior asking price, kept for reference once a listing is marked sold. */
  lastAskingPrice?: string;
  /**
   * Screenshot-import id already returned by the importer. Stored only in the
   * browser catalog so a share link can reload it through the existing GET.
   */
  savedImportId?: string;
}

export interface ScrapeResult {
  name: string | null;
  builder: string | null;
  model: string | null;
  type: string | null;
  year: number | null;
  price: string | null;
  priceNum: number | null;
  lengthFt: number | null;
  lengthM: number | null;
  beamFt: number | null;
  beamM: number | null;
  maxSpeed: number | null;
  cabins: number | null;
  guests: number | null;
  range: number | null;
  engine: string | null;
  engineHours: number | null;
  location: string | null;
  imageUrl: string | null;
  source: string;
  url: string;
  flags?: string[];
  confidence?: "high" | "medium" | "low";
  error?: string;
  code?: ScrapeErrorCode;
  estimatedFields?: string[];
  /** See YachtListing.approx. Omitted when every shown figure is stated. */
  approx?: string[];
  listingStatus?: "active" | "sold";
  lastAskingPrice?: string;
  /** "Price on Request" when the listing has no numeric asking price. */
  priceLabel?: string | null;
  /** Screenshot capture id, when the importer already returned one. */
  savedImportId?: string | null;
}

/** Stable machine-readable error codes from /api/scrape-yacht's error JSON. */
export type ScrapeErrorCode =
  | "blocked"
  | "expired"
  | "login_wall"
  | "not_listing"
  | "invalid_url"
  | "rate_limited"
  | "upstream";

/** Carries the contract's `code` alongside a friendly message. */
export class ScrapeError extends Error {
  code: ScrapeErrorCode;
  constructor(message: string, code: ScrapeErrorCode) {
    super(message);
    this.code = code;
  }
}

/**
 * Friendly, non-technical copy for each contract error code. Never show the
 * raw exception text (e.g. "Failed to construct 'URL': Invalid URL") — this
 * is the single place that copy is decided, so client-side and server-side
 * failures read the same way.
 */
const ERROR_MESSAGES: Record<ScrapeErrorCode, string> = {
  blocked: "This site doesn't allow automatic import.",
  expired: "This listing has expired or been removed.",
  login_wall: "This site needs a login, so it can't be imported by link.",
  not_listing: "That link isn't a single yacht listing.",
  invalid_url: "Paste a full https:// listing link.",
  rate_limited: "You've hit the limit of 10 imports an hour. Try again later.",
  upstream: "Could not read this listing right now. Please try again.",
};

/** Map a contract error code to its friendly message; unknown codes fall back to upstream's. */
export function friendlyScrapeError(code: ScrapeErrorCode | string | undefined): string {
  if (code && code in ERROR_MESSAGES) return ERROR_MESSAGES[code as ScrapeErrorCode];
  return ERROR_MESSAGES.upstream;
}

export const SOURCE_COLORS: Record<string, string> = {
  // High-volume aggregators
  YachtWorld: "bg-emerald-400/10 text-emerald-400",
  BoatTrader: "bg-blue-400/10 text-blue-400",
  "boats.com": "bg-purple-400/10 text-purple-400",
  "Yacht.de": "bg-cyan-400/10 text-cyan-400",
  RightBoat: "bg-cyan-400/10 text-cyan-400",
  TheYachtMarket: "bg-cyan-400/10 text-cyan-400",
  YachtBroker: "bg-cyan-400/10 text-cyan-400",
  YATCO: "bg-emerald-400/10 text-emerald-400",
  // Brokerage houses
  Denison: "bg-amber-400/10 text-amber-400",
  Fraser: "bg-amber-400/10 text-amber-400",
  Burgess: "bg-amber-400/10 text-amber-400",
  "Northrop & Johnson": "bg-amber-400/10 text-amber-400",
  "Camper & Nicholsons": "bg-amber-400/10 text-amber-400",
  IYC: "bg-amber-400/10 text-amber-400",
  Moran: "bg-amber-400/10 text-amber-400",
  Edmiston: "bg-amber-400/10 text-amber-400",
  HMY: "bg-amber-400/10 text-amber-400",
  "SI Yachts": "bg-amber-400/10 text-amber-400",
  Galati: "bg-amber-400/10 text-amber-400",
  "United Yacht": "bg-amber-400/10 text-amber-400",
  "Worth Avenue Yachts": "bg-amber-400/10 text-amber-400",
  // Misc
  "Yacht Way": "bg-teal-400/10 text-teal-400",
  Listing: "bg-text-secondary/10 text-text-secondary",
  // Our own fleet — gold accent, consistent with the rest of the site.
  "Gray Yachts": "bg-gold/10 text-gold",
};

export const GRADIENTS = [
  "from-slate-700 via-slate-600 to-blue-900",
  "from-blue-900 via-indigo-800 to-slate-700",
  "from-slate-800 via-teal-900 to-slate-700",
  "from-slate-800 via-emerald-900 to-slate-700",
  "from-indigo-900 via-purple-900 to-slate-800",
  "from-slate-700 via-cyan-900 to-slate-800",
  "from-slate-800 via-rose-900 to-slate-700",
];

export const SEED_YACHTS: YachtListing[] = [
  {
    id: "serenity-ii",
    source: "YachtWorld",
    sourceBadgeColor: "bg-emerald-400/10 text-emerald-400",
    name: "Serenity II",
    builder: "Benetti",
    type: "Motor Yacht",
    year: 2022,
    price: "$8,200,000",
    priceNum: 8200000,
    length: "42m (137.8 ft)",
    lengthNum: 42,
    beam: "8.5m (27.9 ft)",
    beamNum: 8.5,
    maxSpeed: "18 knots",
    maxSpeedNum: 18,
    cabins: "5 cabins / 10 guests",
    cabinsNum: 5,
    range: "3,200 nm",
    rangeNum: 3200,
    location: "Monaco",
    engine: "2× MTU 12V 2000 M72",
    engineHours: "620 hrs",
    engineHoursNum: 620,
    url: "https://www.yachtworld.com/yacht/2022-benetti-oasis-40m-8267590",
    gradient: "from-slate-700 via-slate-600 to-blue-900",
    imageUrl: null,
  },
  {
    id: "windchaser",
    source: "BoatTrader",
    sourceBadgeColor: "bg-blue-400/10 text-blue-400",
    name: "Windchaser",
    builder: "Oyster",
    type: "Sailing Yacht",
    year: 2021,
    price: "$4,750,000",
    priceNum: 4750000,
    length: "28m (91.9 ft)",
    lengthNum: 28,
    beam: "6.8m (22.3 ft)",
    beamNum: 6.8,
    maxSpeed: "12 knots",
    maxSpeedNum: 12,
    cabins: "3 cabins / 6 guests",
    cabinsNum: 3,
    range: "Unlimited (sail)",
    rangeNum: 99999,
    location: "Palma de Mallorca",
    engine: "1× Yanmar 4JH80",
    engineHours: "1,450 hrs",
    engineHoursNum: 1450,
    url: "https://www.boattrader.com/boat/2021-oyster-745-8150322",
    gradient: "from-blue-900 via-indigo-800 to-slate-700",
    imageUrl: null,
  },
  {
    id: "aegean-star",
    source: "YachtWorld",
    sourceBadgeColor: "bg-emerald-400/10 text-emerald-400",
    name: "Aegean Star",
    builder: "Lagoon",
    type: "Catamaran",
    year: 2020,
    price: "$3,100,000",
    priceNum: 3100000,
    length: "35m (114.8 ft)",
    lengthNum: 35,
    beam: "10.2m (33.5 ft)",
    beamNum: 10.2,
    maxSpeed: "10 knots",
    maxSpeedNum: 10,
    cabins: "4 cabins / 8 guests",
    cabinsNum: 4,
    range: "1,800 nm",
    rangeNum: 1800,
    location: "Athens",
    engine: "2× Volvo D4-300",
    engineHours: "2,100 hrs",
    engineHoursNum: 2100,
    url: "https://www.yachtworld.com/yacht/2020-lagoon-seventy-7-8194001",
    gradient: "from-slate-800 via-teal-900 to-slate-700",
    imageUrl: null,
  },
  {
    id: "pacific-horizon",
    source: "Denison",
    sourceBadgeColor: "bg-amber-400/10 text-amber-400",
    name: "Pacific Horizon",
    builder: "Nordhavn",
    type: "Trawler",
    year: 2019,
    price: "$5,900,000",
    priceNum: 5900000,
    length: "36m (118.1 ft)",
    lengthNum: 36,
    beam: "7.8m (25.6 ft)",
    beamNum: 7.8,
    maxSpeed: "12 knots",
    maxSpeedNum: 12,
    cabins: "4 cabins / 8 guests",
    cabinsNum: 4,
    range: "4,500 nm",
    rangeNum: 4500,
    location: "Seattle, WA",
    engine: "2× John Deere 6135",
    engineHours: "3,800 hrs",
    engineHoursNum: 3800,
    url: "https://www.denisonyachtsales.com/yacht/nordhavn-120",
    gradient: "from-slate-800 via-emerald-900 to-slate-700",
    imageUrl: null,
  },
  {
    id: "blue-marlin",
    source: "boats.com",
    sourceBadgeColor: "bg-purple-400/10 text-purple-400",
    name: "Blue Marlin",
    builder: "Viking",
    type: "Sportfisher",
    year: 2023,
    price: "$6,450,000",
    priceNum: 6450000,
    length: "24m (80 ft)",
    lengthNum: 24,
    beam: "6.4m (21 ft)",
    beamNum: 6.4,
    maxSpeed: "38 knots",
    maxSpeedNum: 38,
    cabins: "3 cabins / 6 guests",
    cabinsNum: 3,
    range: "600 nm",
    rangeNum: 600,
    location: "Fort Lauderdale, FL",
    engine: "2× MTU 16V 2000 M96L",
    engineHours: "280 hrs",
    engineHoursNum: 280,
    url: "https://www.boats.com/power-boats/2023-viking-80-8301234",
    gradient: "from-indigo-900 via-purple-900 to-slate-800",
    imageUrl: null,
  },
];

// v6: post-merge sanity-check + per-yacht flags/verified/edited fields.
export const STORAGE_KEY = "gy-compare-catalog-v6";

/** localStorage key holding which catalog yachts are pinned to LEFT/RIGHT. */
export const SLOTS_KEY = "gy-compare-slots";

/** Remove only untouched built-in examples; retain imported or edited records. */
export function withoutDemoYachts(catalog: YachtListing[]): YachtListing[] {
  return catalog.filter(yacht => !SEED_YACHTS.some(seed =>
    seed.id === yacht.id && seed.url === yacht.url && seed.name === yacht.name &&
    !yacht.imageUrl && !(yacht.edited?.length) && !yacht.verified &&
    Object.entries(seed).every(([key, value]) => yacht[key as keyof YachtListing] === value)));
}
export function loadCatalog(): YachtListing[] {
  if (typeof window === "undefined") return [];
  try {
    // Preserve old keys as backups; migrate the latest readable catalog.
    const keys = [STORAGE_KEY, ...Object.keys(localStorage)
      .filter(key => key.startsWith('gy-compare-catalog-') && key !== STORAGE_KEY).sort().reverse()];
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return withoutDemoYachts(parsed.filter(y =>
          y && typeof y.id === 'string' && typeof y.url === 'string'));
      } catch { /* Try the next preserved version. */ }
    }
  } catch { /* Storage is unavailable in some private browser modes. */ }
  return [];
}

export function saveCatalog(catalog: YachtListing[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(catalog));
    return true;
  } catch {
    return false;
  }
}

/**
 * Routed through the /api/yacht-image proxy so images survive Firecrawl's
 * signed-URL expiry. Bump the version when proxy logic changes so existing
 * edge cache entries don't keep serving the old image.
 */
// v6 bypasses previously cached error screenshots; originals now live in R2.
const IMAGE_PROXY_VERSION = 7;
export function yachtImageSrc(listingUrl: string, source?: string | null): string {
  const original = source && /^https?:\/\//.test(source) && !/screenshot|firecrawl|unsplash/i.test(source)
    ? `&source=${encodeURIComponent(source)}` : "";
  return `/api/yacht-image?url=${encodeURIComponent(listingUrl)}${original}&v=${IMAGE_PROXY_VERSION}`;
}

/** Pull the first numeric value out of a display string like "12.5m (40 ft)" or "$2,000,000". */
export function extractFirstNumber(text: string): number {
  const cleaned = text.replace(/,/g, "");
  const m = cleaned.match(/(-?\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : 0;
}

/** Parse the contract's error JSON — or synthesize a friendly one — and throw. */
async function throwScrapeError(res: Response): Promise<never> {
  let code: ScrapeErrorCode | undefined;
  let serverError: unknown;
  try {
    const data: ScrapeResult = await res.json();
    code = data.code;
    serverError = data.error;
  } catch {
    // Non-JSON error page (proxy timeout page, HTML 502, etc). Fall through
    // to the status-based guess below rather than ever surfacing raw text.
  }
  if (!code) {
    code =
      res.status === 429 ? "rate_limited" :
      res.status === 400 ? "invalid_url" :
      res.status === 404 ? "expired" :
      res.status === 422 ? "not_listing" :
      "upstream";
  }
  // The list-page sentence is the one case where the server's wording is
  // more specific than the shared not_listing line. Any other body stays
  // on the friendly map so a raw exception never reaches the visitor.
  const message = serverError === BOAT_LIST_MESSAGE
    ? BOAT_LIST_MESSAGE
    : friendlyScrapeError(code);
  throw new ScrapeError(message, code);
}

export async function scrapeYachtFromUrl(url: string): Promise<YachtListing> {
  let res: Response;
  try {
    res = await fetch(`/api/scrape-yacht?url=${encodeURIComponent(url)}&v=10`, { signal: AbortSignal.timeout(90_000) });
  } catch {
    // Network failure, aborted request, or the 90s client-side timeout —
    // never let a DOMException/TypeError message reach the visitor.
    throw new ScrapeError(friendlyScrapeError("upstream"), "upstream");
  }

  if (!res.ok) return throwScrapeError(res);

  let data: ScrapeResult;
  try {
    data = await res.json();
  } catch {
    return throwScrapeError(res);
  }
  if (data.error) return throwScrapeError(res);

  return listingFromScrapeResult(data, url);
}

export function listingFromScrapeResult(data: ScrapeResult, url: string): YachtListing {
  // Hash for gradient selection
  let hash = 0;
  for (let i = 0; i < url.length; i++) {
    hash = (hash * 31 + url.charCodeAt(i)) | 0;
  }

  const source = data.source || "Listing";
  const lengthM = data.lengthM ?? (data.lengthFt ? Math.round(data.lengthFt * 0.3048 * 10) / 10 : null);
  const beamM = data.beamM ?? (data.beamFt ? Math.round(data.beamFt * 0.3048 * 10) / 10 : null);
  const lengthFt = data.lengthFt ?? (data.lengthM ? Math.round(data.lengthM * 3.281 * 10) / 10 : null);
  const beamFt = data.beamFt ?? (data.beamM ? Math.round(data.beamM * 3.281 * 10) / 10 : null);
  const cabinsN = data.cabins ?? 0;
  const guestsN = data.guests ?? 0;
  const cabinPart = cabinsN > 0 ? `${cabinsN} cabin${cabinsN === 1 ? "" : "s"}` : "";
  const guestPart = guestsN > 0 ? `${guestsN} guest${guestsN === 1 ? "" : "s"}` : "";
  const cabinsLabel = [cabinPart, guestPart].filter(Boolean).join(" / ");
  const beamLabel = beamFt && beamFt > 0
    ? (beamM && beamM > 0 ? `${formatFeetInches(beamFt)} (${beamM} m)` : formatFeetInches(beamFt))
    : beamM && beamM > 0 ? `${beamM} m` : "N/A";
  const listingStatus: YachtListing["listingStatus"] = data.listingStatus === "sold" ? "sold" : "active";
  const location = sanitizeJunkString(data.location) ?? "Unknown";
  const askingPrice = sanitizeJunkString(data.price) ?? sanitizeJunkString(data.priceLabel);
  const shownPrice = listingStatus === "sold" ? "Sold" : (askingPrice ?? "Price on Request");
  // A label of "Price on Request" must not keep a number the extractor guessed
  // beside it. That number would otherwise win the price row.
  const unpriced = shownPrice === "Price on Request" || shownPrice === "Sold";
  const savedImportId = savedCaptureId(data.savedImportId);

  return {
    id: `scraped-${Date.now()}-${Math.abs(hash)}`,
    source,
    sourceBadgeColor: SOURCE_COLORS[source] ?? SOURCE_COLORS.Listing,
    name: sanitizeJunkString(data.name) ?? "Unknown Yacht",
    builder: sanitizeJunkString(data.builder) ?? sanitizeJunkString(data.model) ?? "Unknown",
    type: sanitizeJunkString(data.type) ?? "Yacht",
    year: data.year ?? 0,
    // Sold listings never show a dollar figure as if it were still the
    // asking price — the old number survives only in lastAskingPrice.
    price: shownPrice,
    priceNum: unpriced ? 0 : (data.priceNum ?? 0),
    length: lengthM && lengthFt ? `${lengthM}m (${lengthFt} ft)` : lengthFt ? `${lengthFt} ft` : lengthM ? `${lengthM}m` : "N/A",
    lengthNum: lengthM ?? 0,
    beam: beamLabel,
    beamNum: beamM ?? 0,
    maxSpeed: data.maxSpeed ? `${data.maxSpeed} knots` : "N/A",
    maxSpeedNum: data.maxSpeed ?? 0,
    cabins: cabinsLabel || "N/A",
    cabinsNum: cabinsN,
    range: data.range ? `${data.range.toLocaleString()} nm` : "N/A",
    rangeNum: data.range ?? 0,
    location,
    engine: sanitizeJunkString(data.engine) ?? "N/A",
    engineHours: data.engineHours ? `${data.engineHours.toLocaleString()} hrs` : "N/A",
    engineHoursNum: data.engineHours ?? 0,
    url,
    gradient: GRADIENTS[Math.abs(hash) % GRADIENTS.length],
    imageUrl: data.imageUrl ?? null,
    ...(savedImportId ? { savedImportId } : {}),
    flags: data.flags ?? [],
    confidence: data.confidence ?? "medium",
    verified: false,
    edited: [],
    estimatedFields: data.estimatedFields ?? [],
    ...(data.approx?.length ? { approx: data.approx } : {}),
    listingStatus,
    lastAskingPrice: data.lastAskingPrice,
  };
}

/** "a" = first argument wins, "b" = second, "tie" = neither (including "no winner either way"). */
export type Winner = "a" | "b" | "tie";

/**
 * One shared comparison rule for every spec row, used by both the desktop
 * cards and the mobile table so they can never disagree again. A missing
 * value (stored as 0/"N/A"), or a value either side flagged as estimated,
 * never wins AND never loses — it just renders plain. Without the estimated
 * check, a builder-profile guess could out-rank (or lose to) a real number
 * the listing actually stated.
 */
export function compareFieldWinner(
  mine: number,
  theirs: number,
  opts: { lowerIsBetter?: boolean; mineEstimated?: boolean; theirsEstimated?: boolean } = {},
): Winner {
  if (!(mine > 0) || !(theirs > 0)) return "tie";
  if (opts.mineEstimated || opts.theirsEstimated) return "tie";
  if (mine === theirs) return "tie";
  if (opts.lowerIsBetter) return mine < theirs ? "a" : "b";
  return mine > theirs ? "a" : "b";
}

/**
 * Which of two listings is the cheaper one, relative to the FIRST argument:
 * "a" = the first, "b" = the second, "tie" = no winner.
 *
 * Two traps this closes. A missing price is stored as 0, so a plain numeric
 * compare ranked a "price on request" listing as the cheapest boat on the
 * page. And the result is argument-relative, not slot-relative — reading it as
 * a slot is what made the right-hand card announce "(lower)" every time it
 * lost, so both cards claimed the lower price at once.
 */
export function comparePrice(mine: number, theirs: number): Winner {
  return compareFieldWinner(mine, theirs, { lowerIsBetter: true });
}

/**
 * A price can take the ▲ only when it is a real confirmed asking price.
 * Sold, estimated, empty, and the literal string "null" all score as missing
 * so they never win or lose.
 */
export function comparablePriceNum(
  yacht: Pick<YachtListing, "price" | "priceNum" | "listingStatus" | "estimatedFields">,
): number {
  if ((yacht.estimatedFields ?? []).includes("price")) return 0;
  const shown = displayPrice(yacht.price, yacht.listingStatus);
  if (shown === "Price on Request" || shown === "Sold") return 0;
  return yacht.priceNum > 0 ? yacht.priceNum : 0;
}

/**
 * The yacht already in a slot stays there until a replacement import succeeds.
 * A failed link must not clear the slot.
 */
export function slotIdAfterImport(
  currentId: string,
  outcome: { ok: true; yachtId: string } | { ok: false },
): string {
  return outcome.ok ? outcome.yachtId : currentId;
}

/**
 * A failed import clears the URL the visitor typed, leaves the boat that was
 * already in the slot, and keeps the error so the empty field does not look
 * like a silent success.
 */
export function slotAfterFailedImport(input: {
  currentId: string;
  error: string;
}): { slotId: string; inputValue: ""; error: string } {
  return {
    slotId: slotIdAfterImport(input.currentId, { ok: false }),
    inputValue: "",
    error: input.error,
  };
}

/* ------------------------------------------------------------------ */
/*  Input sanitation + validation                                      */
/* ------------------------------------------------------------------ */

/** Strip booleans/nulls that leaked through as literal text ("false", "null", "undefined"). */
export function sanitizeJunkString(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed || /^(false|null|undefined)$/i.test(trimmed)) return null;
  return trimmed;
}

/** A year of 0 (no year read) must never render as a literal "0". */
export function displayYear(year: number): string | null {
  return year > 0 ? String(year) : null;
}

/** Same shape as the screenshot-import GET. Version 4, RFC variant. */
const SAVED_IMPORT_ID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

/**
 * A capture id the existing import GET will accept, or undefined.
 * Anything else is dropped so a share link never points at a dead id.
 */
export function savedCaptureId(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return SAVED_IMPORT_ID.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

/** Keep a valid capture id on a catalog yacht. An invalid id leaves the yacht unchanged. */
export function withSavedImportId<T extends { savedImportId?: string }>(
  yacht: T,
  id: string | null | undefined,
): T {
  const saved = savedCaptureId(id);
  if (!saved || yacht.savedImportId === saved) return yacht;
  return { ...yacht, savedImportId: saved };
}

/**
 * A same-site listing file, such as `/listings/journey/hero.jpg`.
 * The comparison card shows this file directly and does not call the photo archive.
 */
export function directListingPhoto(imageUrl: string | null | undefined): string | null {
  if (!imageUrl || !imageUrl.startsWith("/listings/")) return null;
  if (imageUrl.includes("..") || imageUrl.includes("\\") || imageUrl.includes("?") || imageUrl.includes("#")) {
    return null;
  }
  return imageUrl;
}

/** Asking price for display. Sold stays "Sold"; null, blank, and "null" become "Price on Request". */
export function displayPrice(
  price: string | null | undefined,
  listingStatus?: YachtListing["listingStatus"],
): string {
  if (listingStatus === "sold") return "Sold";
  return sanitizeJunkString(price) ?? "Price on Request";
}

/**
 * Validate a pasted listing URL on the client, before any network call.
 * Rejects empty/junk input and any non-https scheme (http, ftp,
 * javascript:, etc.) with the same friendly copy the server uses for
 * "invalid_url" — never the raw `new URL()` exception text.
 */
export function validateListingUrl(raw: string): { ok: true; url: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed.length > MAX_LISTING_URL_LENGTH) return { ok: false, message: LISTING_URL_TOO_LONG };
  const message = friendlyScrapeError("invalid_url");
  if (!trimmed) return { ok: false, message };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, message };
  }
  if (parsed.protocol !== "https:") return { ok: false, message };
  return { ok: true, url: trimmed };
}

/**
 * Two listing URLs are "the same boat" if they canonicalize to the same
 * link (ignoring www, tracking params, trailing slash, and hash). Used to
 * block comparing a boat with itself regardless of which host, tracking
 * params, or trailing slash each copy of the link happened to carry.
 */
export function isSameListing(a: string, b: string): boolean {
  try {
    return canonicalListingUrl(a) === canonicalListingUrl(b);
  } catch {
    return a.trim() === b.trim();
  }
}
