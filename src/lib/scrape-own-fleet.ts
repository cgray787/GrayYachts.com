/**
 * Answer `/fleet/<slug>` imports from our own fleet data.
 *
 * Pasting a Gray Yachts listing into the compare tool used to fetch
 * grayyachts.com from inside the worker, which returns the shell document
 * before the route renders — so the import came back named "Hostinger
 * Horizons" (a build-time title left in the deployed HTML) with every spec
 * null. We are the source of truth for our own boats; there is no reason to
 * ask the network about them.
 */
import { vessels, type Vessel } from "@/lib/fleet";

/** Our own listing hosts. `fleet/<slug>` on any of these is ours. */
const OWN_HOSTS = new Set(["grayyachts.com", "www.grayyachts.com"]);

/**
 * The vessel slug in a Gray Yachts fleet URL, or null if it is not one.
 *
 * Returned verbatim, NOT lowercased: `/fleet/[slug]` matches `v.slug`
 * exactly, so `/fleet/Poulsbo` 404s on the real site. Folding case here
 * would have the API confidently return a boat for a URL our own site does
 * not serve.
 */
export function ownFleetSlug(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!OWN_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  const m = /^\/fleet\/([^/]+)\/?$/.exec(decodeURIComponent(parsed.pathname));
  return m ? m[1] : null;
}

/**
 * Decimal feet from the fleet module's display length — `38'`, `34.5'`,
 * `24'6"`. Returns null for anything that does not parse, rather than a
 * half-read number.
 */
export function parseFleetLength(length: string): number | null {
  const m = /^\s*(\d{1,3}(?:\.\d+)?)\s*'?\s*(?:(\d{1,2}(?:\.\d+)?)\s*"?)?\s*$/.exec(length);
  if (!m) return null;
  const feet = parseFloat(m[1]);
  if (!Number.isFinite(feet) || feet < 5 || feet > 600) return null;
  const inches = m[2] ? parseFloat(m[2]) : 0;
  if (inches >= 12) return null;
  return Math.round((feet + inches / 12) * 10) / 10;
}

/**
 * Numeric price from the fleet module's display price. `"$35,000 OBO"` is a
 * real asking price of 35,000 — the qualifier is a negotiating note, not a
 * reason to drop the figure.
 */
export function parseFleetPrice(price: string): number | null {
  const m = /\$\s*([\d,]+)/.exec(price);
  if (!m) return null;
  const n = parseInt(m[1].replace(/,/g, ""), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Split the fleet `make` into a builder and a model. The field holds both
 * ("Cobalt 293", "Bénéteau Antares 7", "Custom Norsco Aluminum Patrol"), so
 * the first word is the builder and the remainder — when there is one — is
 * the model.
 */
export function splitFleetMake(make: string): { builder: string | null; model: string | null } {
  const parts = make.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { builder: null, model: null };
  if (parts.length === 1) return { builder: parts[0], model: null };
  return { builder: parts[0], model: parts.slice(1).join(" ") };
}

/**
 * The scrape payload for one of our own boats. Every field the compare tool
 * reads is present and explicitly null when we do not record it, so the
 * client never has to tell "we have no beam" from "this key is missing".
 */
export interface OwnFleetRecord {
  name: string;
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
  flags: string[];
  confidence: "high" | "medium" | "low";
  listingStatus: "active" | "sold";
  lastAskingPrice?: string;
}

/**
 * `Vessel` has no status field — only a free-text `badge` — so that is the
 * one place a sold marker can appear. Read it rather than assume every boat
 * we list is still for sale: our own inventory is the set a buyer would hold
 * Connor responsible for, and a sold boat carrying a live asking price into a
 * comparison is the same harm the Azimut 55S fix prevents for third parties.
 */
function fleetVesselSold(vessel: Vessel): boolean {
  return /\b(?:sold|sale\s*pending|under\s*contract)\b/i.test(vessel.badge ?? "");
}

function toRecord(vessel: Vessel, url: string): OwnFleetRecord {
  const { builder, model } = splitFleetMake(vessel.make);
  const lengthFt = parseFleetLength(vessel.length);
  const sold = fleetVesselSold(vessel);
  const price = vessel.price || null;
  return {
    name: vessel.name,
    builder,
    model,
    // We do not record these per vessel; never invent them for our own boats.
    type: null,
    year: vessel.year > 0 ? vessel.year : null,
    price: sold ? "Sold" : price,
    priceNum: sold ? 0 : parseFleetPrice(vessel.price),
    lengthFt,
    lengthM: lengthFt ? Math.round(lengthFt * 0.3048 * 10) / 10 : null,
    beamFt: null,
    beamM: null,
    maxSpeed: null,
    cabins: null,
    guests: null,
    range: null,
    engine: null,
    engineHours: null,
    location: vessel.location || null,
    /* Absolute, not the site-relative path the fleet module stores: a
       consumer that is not rendering on grayyachts.com cannot resolve
       "/listings/poulsbo/hero.jpg", and the photo pipeline only recognises
       http(s) URLs. */
    imageUrl: vessel.image ? new URL(vessel.image, "https://grayyachts.com").href : null,
    source: "Gray Yachts",
    url,
    flags: [],
    confidence: "high",
    listingStatus: sold ? "sold" : "active",
    ...(sold && price ? { lastAskingPrice: price } : {}),
  };
}

/**
 * True for any grayyachts.com URL. Self-fetching ANY of our own pages gets
 * the deployed shell back rather than rendered content (that is where the
 * "Hostinger Horizons" import came from), so a URL of ours that is not a
 * vessel page must be refused outright instead of scraped — otherwise the
 * original bug stays reachable via `/fleet`, `/`, or a brochure PDF.
 */
export function isOwnUrl(url: string): boolean {
  try {
    return OWN_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Our record for a `/fleet/<slug>` URL. Returns null when the URL is not one
 * of ours; returns `{ found: false }` when it is ours but names no vessel we
 * list (the caller answers `not_listing` — a 404 on our own site is not a
 * boat, and fetching it would only find our 404 page).
 */
export function ownFleetListing(
  url: string,
): { found: true; record: OwnFleetRecord } | { found: false } | null {
  const slug = ownFleetSlug(url);
  if (!slug) return null;
  // Exact match, mirroring src/app/(marketing)/fleet/[slug]/page.tsx.
  const vessel = vessels.find((v) => v.slug === slug);
  return vessel ? { found: true, record: toRecord(vessel, url) } : { found: false };
}
