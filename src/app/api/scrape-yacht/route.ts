import { fetchBoatsGroupListing } from "@/lib/boats-group-api";
import { capturedYacht } from "@/lib/captured-yacht";
import { extractWithVision } from "@/lib/yacht-screenshot-extract";
import { photoBucket } from "@/lib/yacht-photo-store";
import { resolveYachtPhoto } from "@/lib/resolve-yacht-photo";
import { isGenericShareImage } from "@/lib/listing-share-image";
import { blockedListingPage, canonicalListingUrl, photosFromHtml } from "@/lib/yacht-photo-candidates";
import { NextRequest, NextResponse } from "next/server";
import { clientIp, rateLimited, rateLimitResponse, SCRAPE_LIMIT } from "@/lib/rate-limit";
import { jev, jevAvailable } from "@/lib/jev";
import { applyVerification, buildVerifyQuestions, buildVerifyState, htmlToText, type VerifyContext } from "@/lib/scrape-verify";
import { assertPublicHttpUrl } from "@/lib/scrape-shared";
import { FIRECRAWL_SCRAPE_URL } from "@/lib/scrape-providers";
import {
  blockedPage,
  BEAM_LABEL,
  cityStateLocation,
  classifyPageProblem,
  cleanLocation,
  cleanYear,
  dedupeAdjacentTokens,
  ERROR_MESSAGE,
  ERROR_STATUS,
  cabinCountFromText,
  approximateBeamFt,
  engineFromListing,
  engineHoursCorroborated,
  labelledYear,
  lengthWhenPageHasNoSpecTable,
  mainEngineHours,
  maskGeneratorHours,
  nullUnsupportedPageSpecs,
  pageBeamFeet,
  pageHasSpecSection,
  parseFeetInches,
  ScrapeError,
  soldListingPage,
  stripAmpHorsepower,
  stripTrailingYearTail,
  valueStatedOnPage,
  yearFromTitle,
  type ErrorCode,
} from "@/lib/scrape-classify";
import { isOwnUrl, ownFleetListing } from "@/lib/scrape-own-fleet";
import {
  BOAT_LIST_MESSAGE,
  MAX_LISTING_URL_LENGTH,
  isBoatListPage,
  normalizeAskingPrice,
  sourceBacksListing,
} from "@/lib/scrape-listing-evidence";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface ScrapedYacht {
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
  /**
   * Per-field warnings produced by the post-merge sanity-check pass. Empty
   * array = nothing implausible detected. Each entry names a field and a
   * short reason ("length: vision said 14.6ft but model 435 implies 43.5ft —
   * preferred URL value"). The frontend uses this to flag cards as
   * "Needs review" before the user shares them with a client.
   */
  flags: string[];
  /** Coarse confidence rollup for at-a-glance UI badges. */
  confidence: "high" | "medium" | "low";
  /**
   * Field keys whose value did NOT come from the listing itself — a length
   * inferred from the model number, or a type taken from a builder profile.
   * Numeric specs the page does not state are null, not estimated: a number
   * the listing never printed is N/A, including one we used to label
   * "Estimate".
   */
  estimatedFields?: EstimatedField[];
  /**
   * Fields kept from the model name or the extract because the page never
   * rendered a spec table. The compare card prints a subtle "approx." mark.
   * A stated spec is never listed here.
   */
  approx?: string[];
  /** "sold" when the page presents the boat as sold / pending / off market. */
  listingStatus?: "active" | "sold";
  /** The figure a sold listing still displays, kept out of `price`. */
  lastAskingPrice?: string;
  /** "Price on Request" when there is no numeric asking price. Absent when sold or priced. */
  priceLabel?: string;
}

/** Data fields that can carry an estimated rather than a published value. */
type EstimatedField =
  | "beam"
  | "maxSpeed"
  | "cabins"
  | "guests"
  | "range"
  | "engine"
  | "length"
  | "year"
  | "type";

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function firstMatch(html: string, ...patterns: RegExp[]): string | null {
  for (const p of patterns) {
    const m = html.match(p);
    if (m?.[1]?.trim()) return m[1].trim();
  }
  return null;
}

function parseNumber(str: string | null): number | null {
  if (!str) return null;
  const cleaned = str.replace(/[,$\s]/g, "");
  const n = parseFloat(cleaned);
  return isNaN(n) ? null : n;
}

function ftToM(ft: number): number {
  return Math.round(ft * 0.3048 * 10) / 10;
}

function mToFt(m: number): number {
  return Math.round(m * 3.281 * 10) / 10;
}

function detectSource(url: string): string {
  const l = url.toLowerCase();
  // High-volume aggregators
  if (l.includes("yachtworld")) return "YachtWorld";
  if (l.includes("boattrader")) return "BoatTrader";
  if (l.includes("boats.com")) return "boats.com";
  if (l.includes("yacht.de") || l.includes("yachtall")) return "Yacht.de";
  if (l.includes("rightboat")) return "RightBoat";
  if (l.includes("theyachtmarket")) return "TheYachtMarket";
  if (l.includes("yachtbroker.org")) return "YachtBroker";
  if (l.includes("yatco")) return "YATCO";
  // Brokerage houses (luxury / superyacht)
  if (l.includes("denison")) return "Denison";
  if (l.includes("fraseryachts") || l.includes("fraser.")) return "Fraser";
  if (l.includes("burgessyachts") || l.includes("burgess.")) return "Burgess";
  if (l.includes("northropandjohnson") || l.includes("northrop")) return "Northrop & Johnson";
  if (l.includes("camperandnicholsons") || l.includes("camperandnicholson")) return "Camper & Nicholsons";
  if (l.includes("iyc.com") || l.includes("iyc-")) return "IYC";
  if (l.includes("moranyachts")) return "Moran";
  if (l.includes("edmiston")) return "Edmiston";
  if (l.includes("hmy")) return "HMY";
  if (l.includes("siyachts") || l.includes("staten")) return "SI Yachts";
  if (l.includes("galatiyachts") || l.includes("galati")) return "Galati";
  if (l.includes("unitedyacht") || l.includes("uys.")) return "United Yacht";
  if (l.includes("worth") && l.includes("yacht")) return "Worth Avenue Yachts";
  if (l.includes("bluepoint")) return "Bluepointe";
  if (l.includes("yachtcontroller")) return "Yacht Controller";
  // Anything else — Firecrawl + vision still works, frontend just shows "Listing".
  return "Listing";
}

/* ------------------------------------------------------------------ */
/*  JSON-LD structured data extractor                                  */
/* ------------------------------------------------------------------ */

function extractJsonLd(html: string): Record<string, unknown> | null {
  const pattern = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    try {
      const data = JSON.parse(match[1]);
      // Could be array or single object
      const items = Array.isArray(data) ? data : [data];
      for (const item of items) {
        const t = (item["@type"] || "").toLowerCase();
        if (
          t.includes("product") ||
          t.includes("vehicle") ||
          t.includes("boat") ||
          t.includes("offer")
        ) {
          return item as Record<string, unknown>;
        }
      }
      // If no specific type, return first with a name
      for (const item of items) {
        if (item.name) return item as Record<string, unknown>;
      }
    } catch {
      // invalid JSON, skip
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/*  Open Graph extractor                                               */
/* ------------------------------------------------------------------ */

function extractOg(html: string): Record<string, string> {
  const og: Record<string, string> = {};
  const pattern = /<meta[^>]*property=["'](og:[^"']+)["'][^>]*content=["']([^"']*)["'][^>]*\/?>/gi;
  let m;
  while ((m = pattern.exec(html)) !== null) {
    og[m[1]] = m[2];
  }
  // Also try reversed attribute order
  const pattern2 = /<meta[^>]*content=["']([^"']*)["'][^>]*property=["'](og:[^"']+)["'][^>]*\/?>/gi;
  while ((m = pattern2.exec(html)) !== null) {
    og[m[2]] = m[1];
  }
  // Twitter card meta tags (name= instead of property=)
  const twitterPattern = /<meta[^>]*name=["'](twitter:[^"']+)["'][^>]*content=["']([^"']*)["'][^>]*\/?>/gi;
  while ((m = twitterPattern.exec(html)) !== null) {
    og[m[1]] = m[2];
  }
  const twitterPattern2 = /<meta[^>]*content=["']([^"']*)["'][^>]*name=["'](twitter:[^"']+)["'][^>]*\/?>/gi;
  while ((m = twitterPattern2.exec(html)) !== null) {
    og[m[2]] = m[1];
  }
  return og;
}

/* ------------------------------------------------------------------ */
/*  HTML meta / title extractor                                        */
/* ------------------------------------------------------------------ */

function extractTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m?.[1]?.trim()?.replace(/\s+/g, " ") ?? null;
}

/* ------------------------------------------------------------------ */
/*  Price extractor                                                    */
/* ------------------------------------------------------------------ */

function extractPrice(html: string, jsonLd: Record<string, unknown> | null): { price: string | null; priceNum: number | null } {
  // Try JSON-LD first
  if (jsonLd) {
    const offers = jsonLd.offers as Record<string, unknown> | undefined;
    if (offers?.price) {
      const num = parseNumber(String(offers.price));
      if (num && num > 1000) {
        return { price: `$${num.toLocaleString()}`, priceNum: num };
      }
    }
    if (jsonLd.price) {
      const num = parseNumber(String(jsonLd.price));
      if (num && num > 1000) {
        return { price: `$${num.toLocaleString()}`, priceNum: num };
      }
    }
  }

  // Try common HTML patterns
  const pricePatterns = [
    /class=["'][^"']*price[^"']*["'][^>]*>\s*\$?([\d,]+)/i,
    /itemprop=["']price["'][^>]*content=["']([\d,.]+)["']/i,
    /(?:asking|list|sale)\s*price[^$]*\$([\d,]+)/i,
    /data-price=["']([\d,.]+)["']/i,
    />\s*(?:USD\s*)?\$([\d,]{6,})/,
    /(?:€|EUR)\s*([\d,. ]+)/i,
  ];

  for (const p of pricePatterns) {
    const m = html.match(p);
    if (m?.[1]) {
      const num = parseNumber(m[1]);
      if (num && num > 10000) {
        return { price: `$${num.toLocaleString()}`, priceNum: num };
      }
    }
  }

  return { price: null, priceNum: null };
}

/* ------------------------------------------------------------------ */
/*  Spec extractors                                                    */
/* ------------------------------------------------------------------ */

function extractLength(html: string, jsonLd: Record<string, unknown> | null): { ft: number | null; m: number | null } {
  // JSON-LD
  if (jsonLd) {
    for (const key of ["length", "vehicleLength", "boatLength"]) {
      const val = jsonLd[key];
      if (val) {
        const num = parseNumber(String(typeof val === "object" ? (val as Record<string, unknown>).value : val));
        if (num) {
          if (num > 100) return { ft: num, m: ftToM(num) }; // likely feet
          return { ft: mToFt(num), m: num }; // likely meters
        }
      }
    }
  }

  // HTML patterns — accept LOA, Length Overall, Overall Length, Hull Length, loa, with : - = or whitespace separators
  const ftMatch = firstMatch(html,
    /(?:length\s*overall|overall\s*length|hull\s*length|length|loa|l\.o\.a\.?)[^>]{0,40}?[:\-=]?\s*(\d+(?:\.\d+)?)\s*(?:'|ft\b|feet\b|foot\b)/i,
    /(\d+(?:\.\d+)?)\s*(?:'|ft\b|feet\b|foot\b)[^>]{0,20}?(?:length|loa|l\.o\.a\.?|overall)/i,
    />(\d{2,3}(?:\.\d+)?)\s*(?:'|ft|feet|foot)s?\s*</i,
    /(\d{2,3}(?:\.\d+)?)\s*(?:ft\.|feet)\b/i,
  );
  if (ftMatch) {
    const ft = parseNumber(ftMatch);
    if (ft && ft > 10 && ft < 500) return { ft, m: ftToM(ft) };
  }

  const mMatch = firstMatch(html,
    /(?:length\s*overall|overall\s*length|hull\s*length|length|loa|l\.o\.a\.?)[^>]{0,40}?[:\-=]?\s*(\d+(?:\.\d+)?)\s*m(?:eter|etre)?s?\b/i,
    /(\d+(?:\.\d+)?)\s*m(?:eter|etre)?s?[^>]{0,20}?(?:length|loa|l\.o\.a\.?|overall)/i,
  );
  if (mMatch) {
    const m = parseNumber(mMatch);
    if (m && m > 3 && m < 150) return { ft: mToFt(m), m };
  }

  return { ft: null, m: null };
}

function extractBeam(html: string): { ft: number | null; m: number | null } {
  /* Feet-and-inches first: brokerage spec tables write "Beam: 15 ft 5 in"
     and the plain-number patterns below silently drop the inches, turning
     Denison's 15'5" into a flat 15 ft. Run it over the text rather than the
     markup — the label and the figure sit in adjacent <td>s, so the tags
     between them have to go first. */
  const fi = parseFeetInches(htmlToText(html), BEAM_LABEL, { min: 3, max: 80 });
  if (fi) return { ft: fi, m: ftToM(fi) };

  const ftMatch = firstMatch(html,
    /(?:beam\s*overall|overall\s*beam|max(?:imum)?\s*beam|beam|width)[^>]{0,40}?[:\-=]?\s*(\d+(?:\.\d+)?)\s*(?:'|ft\b|feet\b|foot\b)/i,
    /(?:beam|width)\D{0,30}(\d+(?:\.\d+)?)\s*(?:'|ft\b)/i,
  );
  if (ftMatch) {
    const ft = parseNumber(ftMatch);
    if (ft && ft > 3 && ft < 80) return { ft, m: ftToM(ft) };
  }

  const mMatch = firstMatch(html,
    /(?:beam\s*overall|overall\s*beam|max(?:imum)?\s*beam|beam|width)[^>]{0,40}?[:\-=]?\s*(\d+(?:\.\d+)?)\s*m(?:eter|etre)?s?\b/i,
    /(?:beam|width)\D{0,30}(\d+(?:\.\d+)?)\s*m\b/i,
  );
  if (mMatch) {
    const m = parseNumber(mMatch);
    if (m && m > 1 && m < 25) return { ft: mToFt(m), m };
  }

  return { ft: null, m: null };
}

function extractSpeed(html: string): number | null {
  /* Cruising speed is not maximum speed. */
  const s = firstMatch(html,
    /(?:max|top)\s*speed[^>]*?(\d+(?:\.\d+)?)\s*(?:kn|knots|kts)/i,
    /(\d+(?:\.\d+)?)\s*(?:kn|knots|kts)\s*(?:max|top)/i,
  );
  const n = parseNumber(s);
  return (n && n > 2 && n < 100) ? n : null;
}

function extractCabins(html: string): number | null {
  const s = firstMatch(html,
    /(\d+)\s*(?:cabin|stateroom|berth)/i,
    /cabin[s]?\s*[:\-]?\s*(\d+)/i,
    /stateroom[s]?\s*[:\-]?\s*(\d+)/i,
  );
  const n = parseNumber(s);
  return (n && n >= 1 && n <= 30) ? n : null;
}

function extractGuests(html: string): number | null {
  const s = firstMatch(html,
    /(\d+)\s*(?:guest|passenger|sleep)/i,
    /(?:guest|passenger|sleep)[s]?\s*[:\-]?\s*(\d+)/i,
    /(?:accommodat|sleep)[es]*\s*(?:up\s*to\s*)?(\d+)/i,
  );
  const n = parseNumber(s);
  return (n && n >= 1 && n <= 50) ? n : null;
}

function extractRange(html: string): number | null {
  const s = firstMatch(html,
    /range[^>]*?(\d[\d,]*)\s*(?:nm|nmi|nautical)/i,
    /(\d[\d,]*)\s*(?:nm|nmi|nautical\s*mile)/i,
  );
  const n = parseNumber(s);
  return (n && n >= 50 && n <= 20000) ? n : null;
}

function extractEngine(html: string): string | null {
  const patterns = [
    /(?:engine|power|propulsion)[^<]{0,10}[:\-]\s*([^<]{5,80})/i,
    /(?:caterpillar|cummins|mtu|yanmar|volvo\s*penta|man|detroit|john\s*deere|mercury|honda|suzuki|yamaha|mercruiser)[^<]{0,60}/i,
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m) {
      const val = (m[1] || m[0]).trim().replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
      if (val.length > 4 && val.length < 100) return val;
    }
  }
  return null;
}

function extractEngineHours(html: string): number | null {
  /* Mask generator figures first. A genset runs on its own clock, and the
     loose "(number) hours" fallback below cannot tell the two apart: on the
     Denison 55S the only hours printed were "Generator Hours: 1,052", and
     they were imported as the engine hours — the single number a buyer uses
     to judge how much propulsion life is left.

     Strip the markup BEFORE masking. A spec table puts the label and the
     figure in adjacent cells, and on a real page those carry class
     attributes (`<td class="spec-value">`) that push the gap past what the
     mask will span — so masking raw HTML let the genset figure through on
     exactly the pages this protects.
     "main engine (8953 hrs.)" is the description form boats.com uses when
     the spec accordion never rendered. It wins over a wing-engine clock. */
  const plain = htmlToText(html);
  const described = mainEngineHours(plain);
  if (described != null) return described;
  const text = maskGeneratorHours(plain);
  // Require the "engine hours" or "hours on engine(s)" phrasing to avoid picking up
  // "24 hours" or "open 24 hours" in disclaimers/footers.
  const s = firstMatch(text,
    /engine\s*usage\s*\(\s*hours?\s*\)[^0-9]{0,16}(\d[\d,]*)/i,
    /engine\s*hours?[^>]{0,20}?[:\-=]?\s*(\d[\d,]*)/i,
    /hours?\s*(?:on\s*(?:the\s*)?engines?|of\s*use)[^>]{0,10}?[:\-=]?\s*(\d[\d,]*)/i,
    /(\d[\d,]*)\s*(?:engine\s*)?hours?\b/i,
  );
  const n = parseNumber(s);
  return (n && n >= 1 && n <= 50000) ? n : null;
}

function extractYear(html: string, jsonLd: Record<string, unknown> | null): number | null {
  if (jsonLd) {
    for (const key of ["modelYear", "productionDate", "year"]) {
      const val = jsonLd[key];
      if (val) {
        const n = parseNumber(String(val).slice(0, 4));
        if (n && n >= 1950 && n <= new Date().getFullYear() + 2) return n;
      }
    }
  }

  const s = firstMatch(html,
    /(?:year\s*built|year\s*of\s*manufacture|model\s*year|year)[^>]{0,20}?[:\-=]?\s*(\d{4})/i,
    /(?:built|launched|manufactured|commissioned)\s*(?:in)?\s*[:\-=]?\s*(\d{4})/i,
  );
  const n = parseNumber(s);
  return (n && n >= 1950 && n <= new Date().getFullYear() + 2) ? n : null;
}

function extractLocation(html: string, jsonLd: Record<string, unknown> | null): string | null {
  if (jsonLd) {
    const loc = jsonLd.location || jsonLd.availableAtOrFrom;
    if (loc) {
      if (typeof loc === "string") return loc;
      if (typeof loc === "object") {
        const place = loc as Record<string, unknown>;
        const addr = place.address;
        if (typeof addr === "string") return addr;
        if (typeof addr === "object") {
          const a = addr as Record<string, string>;
          return [a.addressLocality, a.addressRegion, a.addressCountry]
            .filter(Boolean).join(", ");
        }
        if (place.name) return String(place.name);
      }
    }
  }

  const s = firstMatch(html,
    /(?:location|located|port)[^>]*?[:\-]\s*([A-Z][^<,]{2,40}(?:,\s*[A-Z]{2})?)/i,
  );
  if (s) return cleanLocation(s);
  /* Nothing labelled. A plain "Fort Lauderdale, Florida" in the listing
     header is still unambiguously where the boat lies — Denison prints it
     with no "Location:" label at all, so the 55S reported no location
     despite naming its city twice on the page. */
  return cityStateLocation(htmlToText(html));
}

function extractImage(html: string, og: Record<string, string>, jsonLd: Record<string, unknown> | null): string | null {
  // OG image first. A marketplace's site-wide share card is not this boat.
  if (og["og:image"] && !isGenericShareImage(og["og:image"])) return og["og:image"];

  // Twitter card image
  if (og["twitter:image"] && !isGenericShareImage(og["twitter:image"])) return og["twitter:image"];

  // JSON-LD
  if (jsonLd?.image) {
    const img = jsonLd.image;
    if (typeof img === "string") return img;
    if (Array.isArray(img) && img[0]) return typeof img[0] === "string" ? img[0] : (img[0] as Record<string, string>).url;
    if (typeof img === "object") return (img as Record<string, string>).url;
  }

  // HTML meta fallbacks
  const metaImg = html.match(/<meta[^>]+(?:name|property)=["'](?:image|thumbnail)["'][^>]+content=["']([^"']+)["']/i)
    ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:image|thumbnail)["']/i);
  if (metaImg?.[1]) return metaImg[1];

  // Common gallery/hero image patterns on listing sites
  const heroImg = html.match(/<img[^>]+class=["'][^"']*(?:hero|gallery|listing|main|primary|featured)[^"']*["'][^>]+src=["']([^"']+)["']/i)
    ?? html.match(/<img[^>]+src=["']([^"']+)["'][^>]+class=["'][^"']*(?:hero|gallery|listing|main|primary|featured)[^"']*["']/i);
  if (heroImg?.[1] && !heroImg[1].includes("logo") && !heroImg[1].includes("icon")) return heroImg[1];

  return null;
}

function extractNameAndBuilder(
  html: string,
  og: Record<string, string>,
  jsonLd: Record<string, unknown> | null,
  title: string | null,
): { name: string; builder: string | null; model: string | null } {
  // JSON-LD name
  let fullName = jsonLd?.name ? String(jsonLd.name) : null;
  // OG title
  if (!fullName) fullName = og["og:title"] ?? null;
  // Page title
  if (!fullName) fullName = title;
  // Fallback
  if (!fullName) fullName = "Unknown Yacht";

  // Clean common suffixes
  fullName = fullName
    .replace(/\s*[-|]\s*(YachtWorld|BoatTrader|boats\.com|Denison|for sale).*$/i, "")
    .replace(/\s*for\s*sale.*$/i, "")
    .trim();

  // Try to extract builder (manufacturer) from JSON-LD
  let builder: string | null = null;
  if (jsonLd?.brand) {
    const brand = jsonLd.brand;
    builder = typeof brand === "string" ? brand : (brand as Record<string, string>).name ?? null;
  }
  if (!builder && jsonLd?.manufacturer) {
    const mfr = jsonLd.manufacturer;
    builder = typeof mfr === "string" ? mfr : (mfr as Record<string, string>).name ?? null;
  }

  // Try HTML patterns for builder
  if (!builder) {
    builder = firstMatch(html,
      /(?:builder|manufacturer|make|brand)[^>]*?[:\-]\s*([A-Z][^<,]{2,30})/i,
    );
  }

  // Model from JSON-LD
  let model: string | null = null;
  if (jsonLd?.model) {
    model = typeof jsonLd.model === "string" ? jsonLd.model : (jsonLd.model as Record<string, string>).name ?? null;
  }

  return { name: fullName, builder, model };
}

/* ------------------------------------------------------------------ */
/*  Main scraper                                                       */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/*  URL slug parser — always works, no network needed                  */
/* ------------------------------------------------------------------ */

/** Known yacht builders for matching in URL slugs */
const KNOWN_BUILDERS = [
  "absolute", "american-tug", "american tug", "azimut", "back-cove", "back cove",
  "bayliner", "benetti", "bertram", "beneteau", "boston-whaler", "boston whaler",
  "burger", "cabo", "carver", "catalina", "chris-craft", "chris craft",
  "cobalt", "cruisers", "cutwater", "defever", "dufour", "fairline",
  "ferretti", "formula", "fountain", "four-winns", "four winns",
  "galeon", "grady-white", "grady white", "grand-banks", "grand banks",
  "hatteras", "hinckley", "hunter", "hylas", "island-packet", "island packet",
  "jeanneau", "kadey-krogen", "kadey krogen", "lagoon", "lazzara", "leopard",
  "lurssen", "malibu", "maritimo", "mastercraft", "meridian",
  "monte-carlo", "monte carlo", "nautica", "nordhavn", "nordic-tug", "nordic tug",
  "ocean-alexander", "ocean alexander", "oyster", "pacific-mariner", "pacific mariner",
  "pershing", "prestige", "princess", "ranger", "ranger-tugs", "ranger tugs",
  "regal", "regulator", "riva", "riviera", "robalo", "sailfish", "sabre",
  "san-lorenzo", "san lorenzo", "scout", "sea-ray", "sea ray", "searay",
  "sunseeker", "tiara", "true-north", "true north", "viking", "wellcraft",
  "yellowfin",
];

function parseUrlSlug(url: string): Partial<ScrapedYacht> {
  const source = detectSource(url);
  const result: Partial<ScrapedYacht> = { source, url };

  try {
    const parsed = new URL(url);
    // Combine path + any slug
    const slug = decodeURIComponent(parsed.pathname)
      .toLowerCase()
      .replace(/[_/]/g, "-")
      .replace(/[^a-z0-9\-.\s]/g, " ");

    // Extract year: 4-digit number between 1970–current+2
    const yearMatch = slug.match(/\b(19[7-9]\d|20[0-4]\d)\b/);
    if (yearMatch) result.year = parseInt(yearMatch[1]);

    // Extract builder
    for (const b of KNOWN_BUILDERS) {
      const pattern = b.replace(/[- ]/g, "[- ]?");
      if (new RegExp(`\\b${pattern}\\b`, "i").test(slug)) {
        result.builder = b.split(/[- ]/).map(w => w[0].toUpperCase() + w.slice(1)).join(" ");
        break;
      }
    }

    // Extract model — anything after builder or year in the slug
    const parts = slug.split("-").filter(Boolean);
    const nonNumericParts = parts.filter(p => !/^\d+$/.test(p));

    // Try to build a name: "year builder model" from slug
    if (result.builder && result.year) {
      // Find model text after builder in slug
      const builderIdx = slug.indexOf(result.builder.toLowerCase().replace(/ /g, "-"));
      if (builderIdx >= 0) {
        /* Slugs repeat and over-share. United Yacht writes the length twice
           ("...Viking-54-54-Convertible-NOMAD") and Denison appends the year
           and the city ("...Azimut-55s-2018-Fort-Lauderdale-Florida"), which
           together produced the model "55s 2018 Fort Lauderdale" and the name
           "2024 Viking 54 54 Convertible Nomad". Drop the listing metadata
           tail, then collapse adjacent duplicates. */
        const tail = slug.slice(builderIdx + result.builder.length)
          .replace(/^[-\s]+/, "")
          .split(/[-\s]+/)
          .filter(Boolean)
          .filter(p => !/^\d{7,}$/.test(p)); // remove listing IDs
        const modelTokens = dedupeAdjacentTokens(
          stripTrailingYearTail(tail, new Date().getFullYear() + 2),
        ).slice(0, 4);
        if (modelTokens.length > 0) {
          const modelStr = modelTokens.map(w => w[0].toUpperCase() + w.slice(1)).join(" ");
          if (modelStr) result.model = modelStr;
        }
      }
      result.name = dedupeAdjacentTokens(
        [result.year, result.builder, result.model].filter(Boolean).join(" ").split(/\s+/),
      ).join(" ");
    } else if (nonNumericParts.length > 0) {
      result.name = dedupeAdjacentTokens(nonNumericParts)
        .slice(0, 5)
        .filter(p => !/^\d{6,}$/.test(p))
        .map(w => w[0]?.toUpperCase() + w.slice(1))
        .join(" ");
    }

    // Try to extract length from slug (e.g. "80ft" or "40m")
    const ftMatch = slug.match(/(\d{2,3})\s*(?:ft|foot|feet)/);
    if (ftMatch) {
      const ft = parseInt(ftMatch[1]);
      if (ft > 10 && ft < 500) {
        result.lengthFt = ft;
        result.lengthM = Math.round(ft * 0.3048 * 10) / 10;
      }
    }
    const mMatch = slug.match(/(\d{2,3})\s*m\b/);
    if (mMatch && !ftMatch) {
      const m = parseInt(mMatch[1]);
      if (m > 3 && m < 150) {
        result.lengthM = m;
        result.lengthFt = Math.round(m * 3.281 * 10) / 10;
      }
    }

  } catch { /* invalid URL, return what we have */ }

  return result;
}

/* ------------------------------------------------------------------ */
/*  HTML fetch helpers                                                 */
/* ------------------------------------------------------------------ */

const FETCH_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

interface FirecrawlExtract {
  name?: string | null;
  builder?: string | null;
  model?: string | null;
  year?: number | null;
  price?: string | null;
  priceNum?: number | null;
  lengthFt?: number | null;
  lengthM?: number | null;
  beamFt?: number | null;
  beamM?: number | null;
  maxSpeed?: number | null;
  cabins?: number | null;
  guests?: number | null;
  range?: number | null;
  engine?: string | null;
  engineHours?: number | null;
  location?: string | null;
  type?: string | null;
  imageUrl?: string | null;
}

interface FetchResult {
  html: string | null;
  markdown?: string | null;
  firecrawlImageUrl?: string | null;
  firecrawlScreenshot?: string | null;
  firecrawlExtract?: FirecrawlExtract | null;
  /**
   * Why no usable page came back, when we could tell. Carried out of the
   * fetch chain so the handler can answer "expired" or "login_wall" instead
   * of blaming the site for blocking us.
   */
  problem?: ErrorCode | null;
}

const YACHT_EXTRACT_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string", description: "Full listing title exactly as printed for this one vessel (e.g. 'YEAR BUILDER MODEL'). Return null when the page does not name a single vessel." },
    builder: { type: "string", description: "Manufacturer/builder/make exactly as printed. Return null when absent." },
    model: { type: "string", description: "Model name/number exactly as printed. Return null when absent." },
    year: { type: "integer", description: "Model year as integer" },
    price: { type: "string", description: "Asking price as displayed including currency symbol" },
    priceNum: { type: "number", description: "Numeric price value only, no currency or commas" },
    lengthFt: { type: "number", description: "LOA / Length Overall in feet. Convert from meters if only meters shown (1m = 3.281ft)" },
    lengthM: { type: "number", description: "LOA / Length Overall in meters. Convert from feet if only feet shown (1ft = 0.3048m)" },
    beamFt: { type: "number", description: "Beam / max width in feet. Often in specs table or details section" },
    beamM: { type: "number", description: "Beam / max width in meters" },
    maxSpeed: { type: "number", description: "Top/maximum speed in knots. May be listed as 'Max Speed' or 'Top Speed'" },
    cabins: { type: "integer", description: "Number of cabins, staterooms, or berths" },
    guests: { type: "integer", description: "Passenger/guest/sleeping capacity" },
    range: { type: "number", description: "Cruising range in nautical miles (nm)" },
    engine: { type: "string", description: "Full engine description including count, make, model and HP (e.g. '2× Volvo D6-435 IPS600 435hp', 'Twin Cat C18 1150hp')" },
    engineHours: { type: "number", description: "Total engine hours on the engines" },
    location: { type: "string", description: "City, state/country where the boat is located or berthed" },
    type: { type: "string", description: "Vessel type: Motor Yacht, Sailing Yacht, Catamaran, Sportfisher, Trawler, Center Console, Express Cruiser, Flybridge, or Power" },
    imageUrl: { type: "string", description: "URL of the primary/hero photograph of this specific yacht (not a logo, thumbnail, or placeholder). Prefer the first image in the listing's photo gallery." },
  },
};

const FIRECRAWL_PROMPT =
  "This is a yacht/boat listing page. Extract ALL available specifications for THIS specific yacht. Look EVERYWHERE on the page: specification tables, sidebars, collapsed/tabbed sections (Specs, Features, Details, Equipment), AND the long-form prose description — descriptions sometimes state cruising speed, range, or engine in sentences. The length is LOA or Length Overall (convert meters to feet if needed). Beam is the width. Engine: capture the exact count + make + model + total HP as printed on the page (e.g. preserve quad/triple/twin/single — do not collapse a quad into a twin). Engine hours means hours on the propulsion engines — NEVER report generator or genset hours as engine hours. Cabins = staterooms. Guests = sleeping capacity. maxSpeed and range can appear anywhere in description text — but only capture them if they are explicitly stated for THIS yacht; never guess or use a typical value. imageUrl MUST be the URL of the hero/primary photo of THIS yacht (from the photo gallery); never a logo, icon, or placeholder. If this page is not one boat for sale — an article, a homepage, a search, or a brand index — return null for every field. Return null for any field that is not printed on the page. Do NOT return 0, empty strings, the string \"null\", placeholder values, or invented numbers, and never copy an example from this prompt.";

/**
 * Firecrawl v2 request body.
 *
 * v1 was switched off on 2026-12-10 and now answers 410 ENDPOINT_REMOVED, so
 * every Firecrawl-dependent site (YachtWorld, Boat Trader, boats.com) failed
 * in about a second and the catch below reported it as the site blocking us.
 * v2 renames two things: structured extraction moved from a sibling
 * `extract` key into `formats` as `{type:"json"}` (answering in `data.json`,
 * not `data.extract`), and the `screenshot@fullPage` string became
 * `{type:"screenshot", fullPage:true}`.
 */
function isBoatsComListing(url: string): boolean {
  try {
    return new URL(url).hostname.replace(/^www\./, "") === "boats.com";
  } catch {
    return false;
  }
}

export function firecrawlV2Body(url: string) {
  const body = {
    url,
    formats: [
      { type: "json" as const, prompt: FIRECRAWL_PROMPT, schema: YACHT_EXTRACT_SCHEMA },
      // Viewport-only screenshots cut off the spec table on tall listing
      // pages (YachtWorld, BoatTrader, etc all place specs below the hero
      // image), which forced Claude vision to fall back on prompt examples
      // and hallucinate. Full-page gives vision the same scroll the buyer
      // sees.
      { type: "screenshot" as const, fullPage: true },
      "html",
      "markdown",
    ],
  };
  const request: typeof body & {
    onlyMainContent?: false;
    maxAge?: number;
    waitFor?: number;
    actions?: { type: "scroll"; direction: "down" }[];
  } = body;
  /* boats.com only. A live v2 capture (Dec 12 2026, cache hit, 5 credits)
     rendered the gallery and the description and then stopped: no Boat
     Details / Measurements / Propulsion accordion, no <script>, no JSON-LD,
     and no __NEXT_DATA__. There is no expander to click and no embedded spec
     payload to read. The accordion is the <details name="bdp-specs"> block
     that sits below that gallery when the page finishes rendering, so give
     it one scroll and a short wait, keep the whole DOM (onlyMainContent
     would be free to drop a <details> table), and skip the stale cache that
     served the incomplete page. One action is the only added credit. */
  if (!isBoatsComListing(url)) return request;
  return {
    ...body,
    onlyMainContent: false as const,
    maxAge: 0,
    waitFor: 1500,
    actions: [{ type: "scroll" as const, direction: "down" as const }],
  };
}

/**
 * The part of a page worth classifying: its title plus the opening visible
 * text.
 *
 * Classifying a whole HTML document is how a healthy listing gets called
 * expired — "Page not found" sits in an inlined i18n bundle or a hidden
 * client-side error template on plenty of working pages, and a tombstone
 * announces itself in the title and the first screenful, never only in a
 * script tag 40 kB down.
 */
export function classificationSurface(html: string): string {
  if (!html) return "";
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
    ?? /^Title:\s*(.*)$/im.exec(html)?.[1] ?? "";
  /* Scripts and styles are page machinery, not the message to the reader —
     and they are exactly where the false "page not found" strings live. */
  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${title}\n${body.slice(0, 2000)}`;
}

async function tryFetchHtml(url: string): Promise<FetchResult> {
  /* The reason the page was unusable, if any strategy worked it out. A
     deleted Craigslist post and a Facebook login wall both answer 200 with a
     page, so this survives the loop and beats a bare "blocked".

     It is only ever a reason for FAILING — a later strategy that returns a
     clean page still wins. Letting it veto subsequent attempts meant one
     false reading poisoned the whole chain. */
  let problem: ErrorCode | null = null;
  const noteProblem = (text: string, status?: number | null) => {
    const found = classifyPageProblem(classificationSurface(text), status);
    // Keep the first, most specific finding; "blocked" never overwrites a
    // known "expired"/"login_wall".
    if (found && (problem === null || problem === "blocked")) problem = found;
    return found;
  };

  // Strategy 0: Firecrawl — AI-powered extraction + screenshot
  const firecrawlKey = process.env.FIRECRAWL_API_KEY;
  if (firecrawlKey) {
    try {
      const res = await fetch(FIRECRAWL_SCRAPE_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${firecrawlKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(firecrawlV2Body(url)),
        signal: AbortSignal.timeout(30000),
      });
      if (res.ok) {
        const json = await res.json() as {
          success?: boolean;
          data?: {
            html?: string;
            markdown?: string;
            json?: FirecrawlExtract;
            screenshot?: string;
            metadata?: { ogImage?: string; title?: string; statusCode?: number };
          };
        };
        const html = json?.data?.html ?? "";
        const markdown = json?.data?.markdown ?? null;
        const firecrawlExtract = json?.data?.json ?? null;
        const ogImage = json?.data?.metadata?.ogImage ?? null;
        const firecrawlImageUrl = ogImage && !isGenericShareImage(ogImage) ? ogImage : null;
        const firecrawlScreenshot = json?.data?.screenshot ?? null;
        const upstreamStatus = json?.data?.metadata?.statusCode ?? null;
        const title = json?.data?.metadata?.title ?? "";
        /* Classify before deciding: the page Firecrawl rendered may be a
           tombstone, a login wall or a bot check. Only the last of those is
           the site refusing us. */
        const found =
          noteProblem(title, upstreamStatus) ??
          noteProblem(markdown ?? "") ??
          noteProblem(html);
        if (found || blockedListingPage(html) || blockedListingPage(markdown ?? "")
          || blockedListingPage(title)) throw new Error("Unusable listing page");
        const validHtml = html.length > 500 ? html : null;
        if (!validHtml && !markdown && !firecrawlExtract) throw new Error('Empty listing');
        return { html: validHtml, markdown, firecrawlExtract, firecrawlImageUrl, firecrawlScreenshot, problem };
      }
      /* A non-ok Firecrawl answer used to vanish into the catch below, which
         is how the v1 shutdown looked like every site blocking us at once.
         Log the status and the error code — never the key or the body. */
      let code: string | undefined;
      try {
        const body = await res.json() as { error?: string; code?: string };
        code = body?.code ?? body?.error;
      } catch { /* non-JSON error body */ }
      console.warn(
        `[scrape-yacht] Firecrawl v2 answered ${res.status}${code ? ` (${String(code).slice(0, 80)})` : ""} — falling back to direct fetch`,
      );
    } catch { /* fall through to other strategies */ }
  }

  // Strategy 1: Direct fetch
  try {
    const res = await fetch(url, {
      headers: FETCH_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    const html = res.ok || res.status === 404 || res.status === 410 ? await res.text() : null;
    // The listing's own 404/410 is the clearest "this is gone" we ever get.
    noteProblem(html ?? "", res.status);
    if (res.ok && html) {
      // Check for Cloudflare challenge pages
      if (html.length > 500 && !blockedListingPage(html)) {
        return { html, problem: null };
      }
    }
  } catch { /* try next */ }

  // Strategy 2: Jina AI Reader — renders JS, bypasses some bot protection
  try {
    const jinaUrl = `https://r.jina.ai/${url}`;
    const res = await fetch(jinaUrl, {
      headers: {
        "Accept": "text/html",
        "X-Return-Format": "html",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) {
      const html = await res.text();
      noteProblem(html);
      if (html.length > 500 && !blockedListingPage(html)) {
        return { html, problem: null };
      }
    }
  } catch { /* try next */ }

  // Strategy 3: allorigins.win proxy
  try {
    const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`;
    const res = await fetch(proxyUrl, {
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const html = await res.text();
      noteProblem(html);
      if (html.length > 500 && !blockedListingPage(html)) {
        return { html, problem: null };
      }
    }
  } catch { /* try next */ }

  return { html: null, problem };
}

/* ------------------------------------------------------------------ */
/*  Spec database lookup — superyachts.com, manufacturer sites         */
/* ------------------------------------------------------------------ */

/** Cache the sitemap in memory for the lifetime of the worker */
let sitemapCache: string | null = null;

async function discoverSpecUrl(builder: string, model: string | null): Promise<string | null> {
  // Fetch and cache the superyachts.com yacht-models sitemap
  // Contains all model URLs with their unpredictable numeric suffixes
  if (!sitemapCache) {
    try {
      const res = await fetch(
        "https://www.superyachts.com/sitemap-yacht-models.xml.gz",
        { headers: FETCH_HEADERS }
      );
      if (!res.ok) return null;
      // .gz file needs explicit decompression
      const ds = new DecompressionStream("gzip");
      const decompressed = res.body!.pipeThrough(ds);
      sitemapCache = await new Response(decompressed).text();
    } catch { return null; }
  }

  if (!sitemapCache) return null;

  // Search for matching model URL in sitemap
  const searchTerm = `${builder}${model ? "-" + model : ""}`.toLowerCase().replace(/\s+/g, "-");
  const pattern = new RegExp(
    `https://www\\.superyachts\\.com/new-build/models/${searchTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^<\\s]*/specs`,
    "i"
  );
  const match = sitemapCache.match(pattern);
  if (match) return match[0];

  // Also try without model number (just builder name)
  if (model) {
    const builderOnly = builder.toLowerCase().replace(/\s+/g, "-");
    const loosePattern = new RegExp(
      `https://www\\.superyachts\\.com/new-build/models/${builderOnly}-[^<\\s]*/specs`,
      "gi"
    );
    const allMatches = [...sitemapCache.matchAll(loosePattern)].map(m => m[0]);
    // Find the best match by checking if the model number appears in the URL
    if (model) {
      const modelLower = model.toLowerCase().replace(/\s+/g, "-");
      const best = allMatches.find(u => u.includes(modelLower));
      if (best) return best;
    }
    // Return first match as fallback
    if (allMatches.length > 0) return allMatches[0];
  }

  return null;
}

async function lookupSpecsFromDatabase(
  builder: string | null,
  model: string | null
): Promise<Partial<ScrapedYacht>> {
  if (!builder) return {};

  // Step 1: Discover the correct superyachts.com URL via their sitemap
  const discoveredUrl = await discoverSpecUrl(builder, model);
  if (!discoveredUrl) return {};

  try {
    const res = await fetch(discoveredUrl, { headers: FETCH_HEADERS });
    if (!res.ok) return {};
    const html = await res.text();
    if (html.length < 500) return {};

    const result: Partial<ScrapedYacht> = {};

    // superyachts.com is a Nuxt SSR app — data in window.__NUXT__ IIFE
    // Parse the function params and args to resolve variable values
    const nuxtIdx = html.indexOf("window.__NUXT__=(function(");
    if (nuxtIdx >= 0) {
      try {
        const nuxtEnd = html.indexOf("</script>", nuxtIdx);
        const nuxtBlock = html.slice(nuxtIdx, nuxtEnd);

        // 1. Extract param names from "function(a,b,c,...)"
        const funcParamStart = nuxtBlock.indexOf("function(");
        const pStart = funcParamStart >= 0 ? funcParamStart + "function(".length : nuxtBlock.indexOf("(") + 1;
        const pEnd = nuxtBlock.indexOf(")", pStart);
        const params = nuxtBlock.slice(pStart, pEnd).split(",").map(s => s.trim());

        // 2. Find the return object to identify which vars hold which fields
        const retIdx = nuxtBlock.indexOf("return ");
        const retBody = nuxtBlock.slice(retIdx, retIdx + 200000);

        // 3. For each spec field, find what variable name is used
        const fieldVars: Record<string, string> = {};
        for (const field of ["length_m", "length_ft", "beam", "max_speed", "cabins", "guests"]) {
          const m = retBody.match(new RegExp(`\\b${field}:(\\w+)`));
          if (m) fieldVars[field] = m[1];
        }

        // 4. Find which param indices we need (only need the highest index)
        const neededIndices = new Map<number, string>(); // paramIndex -> fieldName
        let maxNeeded = 0;
        for (const [field, varName] of Object.entries(fieldVars)) {
          const idx = params.indexOf(varName);
          if (idx >= 0) {
            neededIndices.set(idx, field);
            if (idx > maxNeeded) maxNeeded = idx;
          } else {
            // It might be a literal number, not a variable
            const num = parseFloat(varName);
            if (!isNaN(num)) {
              fieldVars[field] = String(num); // store as literal
            }
          }
        }

        // 5. Parse args list — only up to maxNeeded + buffer
        // Args start after the function body closing }(
        // Find the function body end by searching for }( after the return object
        const funcBodyEnd = nuxtBlock.lastIndexOf("}(");
        const argsStartIdx = funcBodyEnd + 2;
        const argsEndIdx = nuxtBlock.lastIndexOf("))");
        const argsStr = nuxtBlock.slice(argsStartIdx, argsEndIdx);

        // Parse args one at a time up to maxNeeded
        const argValues: string[] = [];
        let ai = 0;
        let argCount = 0;
        while (ai < argsStr.length && argCount <= maxNeeded + 5) {
          const c = argsStr[ai];
          if (c === " " || c === "\n" || c === "\r" || c === "\t") { ai++; continue; }
          if (c === ",") { ai++; continue; }
          if (c === '"' || c === "'") {
            let end = ai + 1;
            while (end < argsStr.length) {
              if (argsStr[end] === "\\") { end += 2; continue; }
              if (argsStr[end] === c) break;
              end++;
            }
            argValues.push(argsStr.slice(ai + 1, end));
            ai = end + 1;
            argCount++;
          } else {
            let end = ai;
            let depth = 0;
            while (end < argsStr.length) {
              if (argsStr[end] === "(" || argsStr[end] === "[" || argsStr[end] === "{") depth++;
              if (argsStr[end] === ")" || argsStr[end] === "]" || argsStr[end] === "}") depth--;
              if (argsStr[end] === "," && depth === 0) break;
              end++;
            }
            argValues.push(argsStr.slice(ai, end).trim());
            ai = end;
            argCount++;
          }
        }

        // 6. Build resolved values
        const resolved: Record<string, number | null> = {};
        for (const [field, varName] of Object.entries(fieldVars)) {
          // Check if it's already a literal number
          const directNum = parseFloat(varName);
          if (!isNaN(directNum)) {
            resolved[field] = directNum;
            continue;
          }
          // Resolve from args
          const idx = params.indexOf(varName);
          if (idx >= 0 && idx < argValues.length) {
            const val = argValues[idx];
            if (val === "null" || val === "void 0" || val === "") {
              resolved[field] = null;
            } else {
              const n = parseFloat(val);
              resolved[field] = isNaN(n) ? null : n;
            }
          }
        }

        // 7. Apply resolved values
        const lm = resolved["length_m"];
        const lf = resolved["length_ft"];
        if (lm && lm > 5 && lm < 200) {
          result.lengthM = Math.round(lm * 10) / 10;
          result.lengthFt = Math.round(lm * 3.281 * 10) / 10;
        } else if (lf && lf > 15 && lf < 600) {
          result.lengthFt = Math.round(lf * 10) / 10;
          result.lengthM = Math.round(lf * 0.3048 * 10) / 10;
        }

        const beamVal = resolved["beam"];
        if (beamVal && beamVal > 1 && beamVal < 30) {
          result.beamM = beamVal;
          result.beamFt = Math.round(beamVal * 3.281 * 10) / 10;
        }

        const speedVal = resolved["max_speed"];
        if (speedVal && speedVal > 3 && speedVal < 80) {
          result.maxSpeed = speedVal;
        }

        const cabinsVal = resolved["cabins"];
        if (cabinsVal && cabinsVal >= 1 && cabinsVal <= 30) {
          result.cabins = cabinsVal;
        }

        const guestsVal = resolved["guests"];
        if (guestsVal && guestsVal >= 1 && guestsVal <= 50) {
          result.guests = guestsVal;
        }

        // 8. Engine — from description text embedded in the args
        // Look for engine manufacturer names followed by model numbers (not just the word alone)
        const engineMatch = nuxtBlock.match(
          /(?:(?:two|three|four|twin|triple|quad)\s+)?(?:MTU\s+\d|Caterpillar\s+\w|Rolls[\s-]?Royce|Volvo\s*Penta|Cummins\s+\w|Yanmar\s+\w)[^."\\]*(?:HP|hp|kW|bhp|ps)/i
        );
        if (engineMatch) {
          result.engine = engineMatch[0].replace(/\\u002F/g, "/").replace(/\\r\\n/g, " ").trim();
        } else {
          // Fallback: just grab the manufacturer + model
          const engineFallback = nuxtBlock.match(
            /(?:(?:two|three|four|twin|triple|quad)\s+)?(?:MTU\s+\d[\w\s-]{5,40}|Caterpillar\s+[\w\s-]{5,30}|Rolls[\s-]?Royce[\w\s-]{5,30}|Volvo\s*Penta[\w\s-]{5,30}|Cummins\s+[\w\s-]{5,30}|Yanmar\s+[\w\s-]{5,30})/i
          );
          if (engineFallback) {
            result.engine = engineFallback[0].replace(/\\u002F/g, "/").trim();
          }
        }
      } catch { /* NUXT parse failed */ }
    }

    return result;
  } catch { return {}; }
}

/* ------------------------------------------------------------------ */
/*  Builder spec profiles — estimate specs from builder + length       */
/* ------------------------------------------------------------------ */

interface BuilderProfile {
  type: string;
  /** beam as fraction of length */
  beamRatio: number;
  /** typical max speed range [min, max] in knots */
  speedRange: [number, number];
  /** cabins per 10ft of length above 30ft (motor) or 25ft (sail) */
  cabinsPerUnit: number;
  /** cabin base length threshold */
  cabinBaseFt: number;
  /** engine template by length bucket */
  engines: Record<string, string>;
  /** default guests per cabin */
  guestsPerCabin: number;
  /** typical range in nm by length bucket */
  rangeByLength: Record<string, number>;
}

const BUILDER_PROFILES: Record<string, BuilderProfile> = {
  // Performance motor yachts
  pershing: {
    type: "Motor Yacht", beamRatio: 0.20, speedRange: [32, 45],
    cabinsPerUnit: 0.6, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "40": "2× MAN V8", "60": "2× MAN V12", "80": "2× MTU 16V 2000", "100": "4× MTU 16V 2000 M96L" },
    rangeByLength: { "40": 300, "60": 400, "80": 500, "100": 600 },
  },
  sunseeker: {
    type: "Motor Yacht", beamRatio: 0.22, speedRange: [28, 38],
    cabinsPerUnit: 0.55, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "50": "2× Volvo Penta IPS", "70": "2× MAN V12", "90": "2× MTU 16V 2000", "100": "2× MTU 16V 2000 M96" },
    rangeByLength: { "50": 300, "70": 400, "90": 500, "100": 600 },
  },
  princess: {
    type: "Motor Yacht", beamRatio: 0.23, speedRange: [25, 35],
    cabinsPerUnit: 0.55, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "40": "2× Volvo Penta IPS500", "60": "2× MAN V8", "75": "2× MAN V12", "90": "2× MTU 12V 2000" },
    rangeByLength: { "40": 300, "60": 350, "75": 400, "90": 500 },
  },
  azimut: {
    type: "Motor Yacht", beamRatio: 0.23, speedRange: [26, 34],
    cabinsPerUnit: 0.55, cabinBaseFt: 28, guestsPerCabin: 2,
    engines: { "40": "2× Volvo Penta IPS", "55": "2× MAN V8", "70": "2× MAN V12", "80": "2× MTU 12V 2000" },
    rangeByLength: { "40": 300, "55": 350, "70": 400, "80": 500 },
  },
  ferretti: {
    type: "Motor Yacht", beamRatio: 0.23, speedRange: [28, 36],
    cabinsPerUnit: 0.55, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "50": "2× MAN V8", "70": "2× MAN V12", "85": "2× MTU 12V 2000", "100": "2× MTU 16V 2000" },
    rangeByLength: { "50": 350, "70": 400, "85": 500, "100": 600 },
  },
  riva: {
    type: "Motor Yacht", beamRatio: 0.22, speedRange: [30, 40],
    cabinsPerUnit: 0.5, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "40": "2× Volvo Penta IPS", "56": "2× MAN V8", "76": "2× MAN V12", "100": "2× MTU 16V 2000" },
    rangeByLength: { "40": 250, "56": 300, "76": 400, "100": 500 },
  },
  benetti: {
    type: "Motor Yacht", beamRatio: 0.21, speedRange: [14, 20],
    cabinsPerUnit: 0.5, cabinBaseFt: 40, guestsPerCabin: 2,
    engines: { "80": "2× MAN V12", "100": "2× MTU 12V 4000", "130": "2× MTU 16V 4000", "160": "2× MTU 20V 4000" },
    rangeByLength: { "80": 2500, "100": 3000, "130": 3500, "160": 4000 },
  },
  viking: {
    type: "Sportfisher", beamRatio: 0.24, speedRange: [32, 42],
    cabinsPerUnit: 0.45, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "40": "2× Cummins QSB6.7", "54": "2× MAN V8", "72": "2× MAN V12", "80": "2× MTU 16V 2000 M96L" },
    rangeByLength: { "40": 400, "54": 450, "72": 500, "80": 600 },
  },
  hatteras: {
    type: "Motor Yacht", beamRatio: 0.25, speedRange: [25, 35],
    cabinsPerUnit: 0.45, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "40": "2× Cummins QSB6.7", "54": "2× Caterpillar C12", "60": "2× CAT C18", "75": "2× CAT C32" },
    rangeByLength: { "40": 400, "54": 500, "60": 600, "75": 700 },
  },
  "sea ray": {
    type: "Motor Yacht", beamRatio: 0.26, speedRange: [28, 38],
    cabinsPerUnit: 0.4, cabinBaseFt: 25, guestsPerCabin: 2,
    engines: { "25": "1× MerCruiser 350", "32": "2× MerCruiser 350", "40": "2× Cummins QSB6.7", "50": "2× Cummins QSC8.3" },
    rangeByLength: { "25": 200, "32": 250, "40": 300, "50": 350 },
  },
  bayliner: {
    type: "Motor Yacht", beamRatio: 0.27, speedRange: [20, 30],
    cabinsPerUnit: 0.8, cabinBaseFt: 25, guestsPerCabin: 2,
    engines: { "25": "1× MerCruiser 5.0L MPI", "32": "2× MerCruiser 350 MAG", "45": "2× Cummins 6BTA 330hp", "58": "2× Cummins 6CTA 450hp" },
    rangeByLength: { "25": 200, "32": 250, "45": 300, "58": 350 },
  },
  "boston whaler": {
    type: "Center Console", beamRatio: 0.30, speedRange: [35, 50],
    cabinsPerUnit: 0.2, cabinBaseFt: 25, guestsPerCabin: 2,
    engines: { "17": "1× Mercury 150", "23": "2× Mercury 300", "28": "2× Mercury 400", "38": "3× Mercury 400V" },
    rangeByLength: { "17": 150, "23": 250, "28": 350, "38": 400 },
  },
  "grady white": {
    type: "Center Console", beamRatio: 0.30, speedRange: [35, 48],
    cabinsPerUnit: 0.2, cabinBaseFt: 25, guestsPerCabin: 2,
    engines: { "18": "1× Yamaha F200", "23": "2× Yamaha F250", "28": "2× Yamaha F300", "37": "3× Yamaha F350" },
    rangeByLength: { "18": 200, "23": 300, "28": 350, "37": 400 },
  },
  lagoon: {
    type: "Catamaran", beamRatio: 0.50, speedRange: [8, 12],
    cabinsPerUnit: 0.5, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "40": "2× Yanmar 4JH57", "46": "2× Yanmar 4JH80", "55": "2× Yanmar 4LHA-STP", "65": "2× Volvo D3-150" },
    rangeByLength: { "40": 1500, "46": 1800, "55": 2000, "65": 2500 },
  },
  beneteau: {
    type: "Sailing Yacht", beamRatio: 0.32, speedRange: [7, 10],
    cabinsPerUnit: 0.45, cabinBaseFt: 25, guestsPerCabin: 2,
    engines: { "30": "1× Yanmar 3YM20", "38": "1× Yanmar 3JH40", "45": "1× Yanmar 4JH57", "55": "1× Yanmar 4JH80" },
    rangeByLength: { "30": 99999, "38": 99999, "45": 99999, "55": 99999 },
  },
  jeanneau: {
    type: "Sailing Yacht", beamRatio: 0.32, speedRange: [7, 10],
    cabinsPerUnit: 0.45, cabinBaseFt: 25, guestsPerCabin: 2,
    engines: { "30": "1× Yanmar 3YM20", "38": "1× Yanmar 3JH40", "45": "1× Yanmar 4JH57", "55": "1× Yanmar 4JH80" },
    rangeByLength: { "30": 99999, "38": 99999, "45": 99999, "55": 99999 },
  },
  oyster: {
    type: "Sailing Yacht", beamRatio: 0.28, speedRange: [8, 11],
    cabinsPerUnit: 0.4, cabinBaseFt: 35, guestsPerCabin: 2,
    engines: { "50": "1× Yanmar 4JH80", "62": "1× Yanmar 4LHA-STP", "75": "1× Yanmar 6LPA-STP2", "88": "1× Scania DI13" },
    rangeByLength: { "50": 99999, "62": 99999, "75": 99999, "88": 99999 },
  },
  nordhavn: {
    type: "Trawler", beamRatio: 0.24, speedRange: [8, 12],
    cabinsPerUnit: 0.4, cabinBaseFt: 35, guestsPerCabin: 2,
    engines: { "40": "1× John Deere 4045", "55": "1× John Deere 6068", "68": "2× John Deere 6090", "96": "2× John Deere 6135" },
    rangeByLength: { "40": 3000, "55": 3500, "68": 4000, "96": 5000 },
  },
  riviera: {
    type: "Motor Yacht", beamRatio: 0.26, speedRange: [28, 36],
    cabinsPerUnit: 0.45, cabinBaseFt: 28, guestsPerCabin: 2,
    engines: { "39": "2× Volvo Penta IPS500", "50": "2× Volvo Penta IPS700", "58": "2× MAN V8", "72": "2× MAN V12" },
    rangeByLength: { "39": 350, "50": 400, "58": 450, "72": 500 },
  },
  absolute: {
    type: "Motor Yacht", beamRatio: 0.24, speedRange: [26, 34],
    cabinsPerUnit: 0.5, cabinBaseFt: 28, guestsPerCabin: 2,
    engines: { "40": "2× Volvo Penta IPS400", "50": "2× Volvo Penta IPS600", "60": "2× Volvo Penta IPS800", "72": "2× MAN V12" },
    rangeByLength: { "40": 300, "50": 350, "60": 400, "72": 450 },
  },
  galeon: {
    type: "Motor Yacht", beamRatio: 0.25, speedRange: [26, 34],
    cabinsPerUnit: 0.5, cabinBaseFt: 28, guestsPerCabin: 2,
    engines: { "32": "2× Volvo Penta D6", "42": "2× Volvo Penta IPS500", "50": "2× Volvo Penta IPS700", "64": "2× MAN V8" },
    rangeByLength: { "32": 250, "42": 300, "50": 350, "64": 400 },
  },
  prestige: {
    type: "Motor Yacht", beamRatio: 0.24, speedRange: [25, 32],
    cabinsPerUnit: 0.5, cabinBaseFt: 28, guestsPerCabin: 2,
    engines: { "42": "2× Volvo Penta IPS500", "52": "2× Volvo Penta IPS700", "59": "2× Volvo Penta IPS800", "69": "2× MAN V8" },
    rangeByLength: { "42": 300, "52": 350, "59": 400, "69": 450 },
  },
  "monte carlo": {
    type: "Motor Yacht", beamRatio: 0.24, speedRange: [24, 30],
    cabinsPerUnit: 0.5, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "52": "2× Volvo Penta IPS700", "66": "2× Volvo Penta IPS950", "76": "2× MAN V12" },
    rangeByLength: { "52": 350, "66": 400, "76": 500 },
  },
  "ocean alexander": {
    type: "Motor Yacht", beamRatio: 0.24, speedRange: [22, 30],
    cabinsPerUnit: 0.45, cabinBaseFt: 35, guestsPerCabin: 2,
    engines: { "45": "2× Caterpillar C9", "70": "2× Caterpillar C18", "84": "2× Caterpillar C32", "100": "2× MTU 12V 2000" },
    rangeByLength: { "45": 400, "70": 500, "84": 600, "100": 700 },
  },
  wellcraft: {
    type: "Center Console", beamRatio: 0.28, speedRange: [32, 45],
    cabinsPerUnit: 0.25, cabinBaseFt: 25, guestsPerCabin: 2,
    engines: { "22": "1× Mercury 250", "26": "2× Mercury 300", "30": "2× Mercury 400", "35": "3× Mercury 400" },
    rangeByLength: { "22": 200, "26": 250, "30": 300, "35": 350 },
  },
  regulator: {
    type: "Center Console", beamRatio: 0.30, speedRange: [35, 48],
    cabinsPerUnit: 0.15, cabinBaseFt: 28, guestsPerCabin: 2,
    engines: { "23": "2× Yamaha F250", "28": "2× Yamaha F350", "34": "3× Yamaha F350", "41": "4× Yamaha F350" },
    rangeByLength: { "23": 250, "28": 300, "34": 350, "41": 400 },
  },
  yellowfin: {
    type: "Center Console", beamRatio: 0.28, speedRange: [35, 50],
    cabinsPerUnit: 0.15, cabinBaseFt: 28, guestsPerCabin: 2,
    engines: { "24": "2× Yamaha F300", "32": "2× Yamaha F425", "36": "3× Yamaha F425", "42": "4× Yamaha F425" },
    rangeByLength: { "24": 250, "32": 300, "36": 350, "42": 400 },
  },
  burger: {
    type: "Motor Yacht", beamRatio: 0.22, speedRange: [12, 18],
    cabinsPerUnit: 0.08, cabinBaseFt: 50, guestsPerCabin: 2,
    engines: { "60": "2× CAT C18", "80": "2× CAT C32", "100": "2× MTU 16V 2000" },
    rangeByLength: { "60": 1500, "80": 2000, "100": 2500 },
  },
  "american tug": {
    type: "Trawler", beamRatio: 0.28, speedRange: [8, 14],
    cabinsPerUnit: 0.08, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "34": "1× Cummins QSB 6.7 380hp", "39": "1× Cummins QSC 8.3 450hp", "44": "2× Cummins QSB 6.7" },
    rangeByLength: { "34": 800, "39": 1000, "44": 1200 },
  },
  "true north": {
    type: "Trawler", beamRatio: 0.28, speedRange: [8, 12],
    cabinsPerUnit: 0.08, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "34": "1× Yanmar 6LY 440hp", "38": "1× Yanmar 6LY 440hp", "44": "2× Yanmar 6LY" },
    rangeByLength: { "34": 600, "38": 800, "44": 1000 },
  },
  "grand banks": {
    type: "Trawler", beamRatio: 0.27, speedRange: [10, 18],
    cabinsPerUnit: 0.08, cabinBaseFt: 32, guestsPerCabin: 2,
    engines: { "36": "2× Cummins QSB 6.7", "42": "2× Cummins QSC 8.3", "54": "2× CAT C9" },
    rangeByLength: { "36": 1200, "42": 1500, "54": 2000 },
  },
  "nordic tug": {
    type: "Trawler", beamRatio: 0.30, speedRange: [8, 12],
    cabinsPerUnit: 0.08, cabinBaseFt: 30, guestsPerCabin: 2,
    engines: { "26": "1× Yanmar 4JH80", "32": "1× Cummins QSB 5.9", "37": "1× Cummins QSB 6.7", "42": "2× Cummins QSB 5.9" },
    rangeByLength: { "26": 600, "32": 800, "37": 1000, "42": 1200 },
  },
  "ranger tugs": {
    type: "Trawler", beamRatio: 0.30, speedRange: [15, 22],
    cabinsPerUnit: 0.10, cabinBaseFt: 25, guestsPerCabin: 2,
    engines: { "25": "1× Volvo D3-220", "27": "1× Volvo D4-300", "29": "1× Volvo D4-300", "31": "1× Volvo D6-380" },
    rangeByLength: { "25": 400, "27": 500, "29": 600, "31": 700 },
  },
  cutwater: {
    type: "Trawler", beamRatio: 0.29, speedRange: [15, 25],
    cabinsPerUnit: 0.10, cabinBaseFt: 24, guestsPerCabin: 2,
    engines: { "24": "1× Yamaha F200", "28": "1× Volvo D4-300", "30": "2× Yamaha F200" },
    rangeByLength: { "24": 350, "28": 450, "30": 500 },
  },
  maritimo: {
    type: "Motor Yacht", beamRatio: 0.26, speedRange: [22, 32],
    cabinsPerUnit: 0.08, cabinBaseFt: 40, guestsPerCabin: 2,
    engines: { "48": "2× Scania DI13", "54": "2× MAN V8", "60": "2× MAN V12", "72": "2× MAN V12 1550hp" },
    rangeByLength: { "48": 400, "54": 500, "60": 600, "72": 700 },
  },
};

/** Estimate specs from builder name + length using builder profiles */
function estimateFromProfile(builder: string | null, lengthFt: number | null): Partial<ScrapedYacht> {
  if (!builder || !lengthFt || lengthFt < 15) return {};

  const key = builder.toLowerCase().replace(/-/g, " ");
  const profile = BUILDER_PROFILES[key] ?? BUILDER_PROFILES[builder.toLowerCase()];
  if (!profile) return {};

  const result: Partial<ScrapedYacht> = {};
  result.type = profile.type;

  // Beam
  const beamFt = Math.round(lengthFt * profile.beamRatio * 10) / 10;
  result.beamFt = beamFt;
  result.beamM = Math.round(beamFt * 0.3048 * 10) / 10;

  // Speed — interpolate within range based on length
  const [minSpd, maxSpd] = profile.speedRange;
  result.maxSpeed = Math.round((minSpd + maxSpd) / 2);

  // Cabins
  const rawCabins = (lengthFt - profile.cabinBaseFt) / 10 * profile.cabinsPerUnit;
  const cabins = Math.max(1, Math.round(rawCabins * 2) / 2);
  result.cabins = Math.round(cabins);
  result.guests = result.cabins * profile.guestsPerCabin;

  // Engine — find closest length bucket
  const buckets = Object.keys(profile.engines).map(Number).sort((a, b) => a - b);
  let engineKey = String(buckets[0]);
  for (const b of buckets) {
    if (lengthFt >= b) engineKey = String(b);
  }
  result.engine = profile.engines[engineKey] ?? null;

  // Range
  const rangeBuckets = Object.keys(profile.rangeByLength).map(Number).sort((a, b) => a - b);
  let rangeKey = String(rangeBuckets[0]);
  for (const b of rangeBuckets) {
    if (lengthFt >= b) rangeKey = String(b);
  }
  result.range = profile.rangeByLength[rangeKey] ?? null;

  return result;
}

/** Builders that use decifeet naming (e.g., "350" = 35ft) */
const DECIFEET_BUILDERS = new Set([
  "boston whaler", "grady white", "wellcraft", "regulator",
  "yellowfin", "robalo", "sailfish", "sea ray", "searay",
  "bayliner", "chaparral", "cobalt", "formula",
  // Center-console / outboard-driven brands that encode length × 10 in their model number
  // (e.g. "Everglades 435" = 43.5 ft). Without this, model "435" is treated as out-of-range
  // and we lose our anchor against vision/AI hallucination.
  "everglades", "pursuit", "intrepid", "hcb", "contender",
  "edgewater", "scout", "jupiter", "midnight express",
  "freeman", "invincible", "valhalla", "scarab",
]);

/** Spelled-out numbers for model names like "Seventy 7", "Sixty 5" */
const WORD_NUMBERS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100,
};

/** Try to infer length from model name/number — most yachts encode length in name */
function inferLengthFromModel(model: string | null, builder: string | null): number | null {
  if (!model) return null;

  const isDecifeetBuilder = builder ? DECIFEET_BUILDERS.has(builder.toLowerCase()) : false;

  // Bayliner 4-digit models: "5788" = 57ft, "4788" = 47ft, "3988" = 39ft
  if (builder && builder.toLowerCase() === "bayliner") {
    const fourDigit = model.match(/^(\d{4})\b/);
    if (fourDigit) {
      const ft = parseInt(fourDigit[1].slice(0, 2));
      if (ft >= 15 && ft <= 80) return ft;
    }
  }

  // Common patterns: "62", "95 Yacht", "400 SLX", "350 Outrage"
  const numMatch = model.match(/^(\d{2,3})\b/);
  if (numMatch) {
    let num = parseInt(numMatch[1]);
    // Decifeet builders: "350" = 35ft, "280" = 28ft
    if (isDecifeetBuilder && num >= 150 && num <= 999) {
      num = Math.round(num / 10);
    }
    if (num >= 15 && num <= 200) return num;
  }

  // Try end-of-string number: "Oasis 40M"
  const endMatch = model.match(/(\d{2,3})\s*(?:m|ft)?$/i);
  if (endMatch) {
    const num = parseInt(endMatch[1]);
    if (num >= 15 && num <= 200) return num;
  }

  // Try spelled-out numbers: "Seventy 7" → 77, "Sixty 5" → 65
  const modelLower = model.toLowerCase();
  for (const [word, base] of Object.entries(WORD_NUMBERS)) {
    if (modelLower.includes(word)) {
      // Check for trailing digit: "Seventy 7" → 77
      const trailingDigitMatch = modelLower.match(new RegExp(`${word}\\s*(\\d)?`));
      const ones = trailingDigitMatch?.[1] ? parseInt(trailingDigitMatch[1]) : 0;
      const total = base + ones;
      if (total >= 20 && total <= 200) return total;
    }
  }

  return null;
}

/* ------------------------------------------------------------------ */
/*  Fallback image — curated yacht photos by type                      */
/* ------------------------------------------------------------------ */

/** Curated Unsplash photo IDs by yacht type — free, high-quality, reliable */
const FALLBACK_IMAGES: Record<string, string[]> = {
  "Motor Yacht": [
    "https://images.unsplash.com/photo-1567899378494-47b22a2ae96a?w=800&h=500&fit=crop",
    "https://images.unsplash.com/photo-1605281317010-fe5ffe798166?w=800&h=500&fit=crop",
    "https://images.unsplash.com/photo-1569263979104-865ab7cd8d13?w=800&h=500&fit=crop",
  ],
  "Sailing Yacht": [
    "https://images.unsplash.com/photo-1534854638093-bada1813ca19?w=800&h=500&fit=crop",
    "https://images.unsplash.com/photo-1540946485063-a40da27545f8?w=800&h=500&fit=crop",
    "https://images.unsplash.com/photo-1559304022-afbf28bc53e0?w=800&h=500&fit=crop",
  ],
  "Catamaran": [
    "https://images.unsplash.com/photo-1605005997079-d4443d180c65?w=800&h=500&fit=crop",
    "https://images.unsplash.com/photo-1544551763-46a013bb70d5?w=800&h=500&fit=crop",
  ],
  "Sportfisher": [
    "https://images.unsplash.com/photo-1544551763-77932f4e30c8?w=800&h=500&fit=crop",
    "https://images.unsplash.com/photo-1551524164-687a55dd1126?w=800&h=500&fit=crop",
  ],
  "Center Console": [
    "https://images.unsplash.com/photo-1551524164-687a55dd1126?w=800&h=500&fit=crop",
    "https://images.unsplash.com/photo-1544551763-77932f4e30c8?w=800&h=500&fit=crop",
  ],
  "Trawler": [
    "https://images.unsplash.com/photo-1567899378494-47b22a2ae96a?w=800&h=500&fit=crop",
    "https://images.unsplash.com/photo-1605281317010-fe5ffe798166?w=800&h=500&fit=crop",
  ],
};

const DEFAULT_YACHT_IMAGES = [
  "https://images.unsplash.com/photo-1567899378494-47b22a2ae96a?w=800&h=500&fit=crop",
  "https://images.unsplash.com/photo-1605281317010-fe5ffe798166?w=800&h=500&fit=crop",
  "https://images.unsplash.com/photo-1569263979104-865ab7cd8d13?w=800&h=500&fit=crop",
];



/* ------------------------------------------------------------------ */
/*  Main scraper — URL parsing + optional HTML scraping                */
/* ------------------------------------------------------------------ */

async function scrapeYacht(url: string): Promise<ScrapedYacht> {
  // Facebook never shows a listing without a login, so a link import can
  // only ever produce a login page dressed up as a boat. Say so up front
  // (and spend nothing on Firecrawl/vision) instead of classifying junk.
  if (/(^|\.)facebook\.com$/i.test(new URL(url).hostname)) throw new ScrapeError("login_wall");
  const source = detectSource(url);

  // ALWAYS parse the URL slug first — this never fails
  const urlData = parseUrlSlug(url);

  // Infer length from model number if not already parsed
  let inferredLengthFt = urlData.lengthFt ?? null;
  if (!inferredLengthFt && urlData.model) {
    inferredLengthFt = inferLengthFromModel(urlData.model, urlData.builder ?? null);
  }

  // Estimate specs from builder profile + length
  const profileData = estimateFromProfile(urlData.builder ?? null, inferredLengthFt);

  // Try to fetch HTML for richer data (but don't fail if blocked)
  const fetchResult = await tryFetchHtml(url);
  let html = fetchResult.html;
  /* A login wall or a removed listing is not a page we should mine for
     specs even when some markup came back — Facebook's wall yielded the
     name "Log in or sign up to view" and a location of "false". */
  if (fetchResult.problem === "login_wall" || fetchResult.problem === "expired") {
    throw new ScrapeError(fetchResult.problem);
  }
  if (!html && !fetchResult.markdown && !fetchResult.firecrawlExtract) {
    throw new ScrapeError(fetchResult.problem ?? "blocked");
  }

  /* A brand or inventory index (United Yacht's Viking page, a boats-for-sale
     root) is a list of boats. Reject it before vision or photo storage so we
     save nothing and do not import one of the rows as the boat. */
  const earlyText = [fetchResult.markdown ?? "", html ? htmlToText(html) : ""].join("\n");
  if (isBoatListPage(url, earlyText)) {
    throw new ScrapeError("not_listing", BOAT_LIST_MESSAGE);
  }

  // Vision extraction: send the Firecrawl screenshot to Claude Haiku 4.5 and
  // read specs the same way a human would. Highest-quality source when present.
  const visionPromise = fetchResult.firecrawlScreenshot
    ? extractWithVision(fetchResult.firecrawlScreenshot)
    : Promise.resolve(null);

  // Always try spec database as fallback for missing fields
  const specData = await lookupSpecsFromDatabase(urlData.builder ?? null, urlData.model ?? null);

  let htmlName: string | null = null;
  let htmlBuilder: string | null = null;
  let htmlModel: string | null = null;
  let htmlPrice: string | null = null;
  let htmlPriceNum: number | null = null;
  let htmlYear: number | null = null;
  let htmlLengthFt: number | null = null;
  let htmlLengthM: number | null = null;
  let htmlBeamFt: number | null = null;
  let htmlBeamM: number | null = null;
  let htmlSpeed: number | null = null;
  let htmlCabins: number | null = null;
  let htmlGuests: number | null = null;
  let htmlRange: number | null = null;
  let htmlEngine: string | null = null;
  let htmlEngineHours: number | null = null;
  let htmlLocation: string | null = null;
  let htmlImageUrl: string | null = null;
  let htmlType: string | null = null;
  let pageTitle: string | null = null;

  /* A bot check, captcha or error page is still 200 OK with a <title>, and
     mining it produces confident nonsense — Boat Trader's interstitial put
     "Performing security verification" on a card as the vessel's name. Treat
     such a page as if no HTML came back at all: the URL slug alone usually
     carries the real year, builder and model, so the fallback is better data
     than the challenge page could ever give. */
  /* One marker list, in scrape-classify. This check used to carry its own
     near-identical copy, so a new WAF vendor had to be remembered in two
     regexes that would drift — and the two could disagree about the same
     page, one deciding the display name while the other decided the error
     code. */
  const challengeTitle = html ? extractTitle(html) : null;
  const isChallengePage =
    !!html && (blockedPage(challengeTitle ?? "") || blockedPage(html.slice(0, 6000)));

  if (isChallengePage) {
    console.warn("[scrape-yacht] blocked by a bot check, falling back to URL parsing:", url);
    html = null;
  }

  if (html) {
    const jsonLd = extractJsonLd(html);
    const og = extractOg(html);
    const title = extractTitle(html);
    pageTitle = title;

    const nameData = extractNameAndBuilder(html, og, jsonLd, title);
    htmlName = nameData.name;
    htmlBuilder = nameData.builder;
    htmlModel = nameData.model;

    const priceData = extractPrice(html, jsonLd);
    htmlPrice = priceData.price;
    htmlPriceNum = priceData.priceNum;

    const length = extractLength(html, jsonLd);
    htmlLengthFt = length.ft;
    htmlLengthM = length.m;

    const beam = extractBeam(html);
    htmlBeamFt = beam.ft;
    htmlBeamM = beam.m;

    htmlYear = extractYear(html, jsonLd);
    htmlSpeed = extractSpeed(html);
    htmlCabins = extractCabins(html);
    htmlGuests = extractGuests(html);
    htmlRange = extractRange(html);
    htmlEngine = extractEngine(html);
    htmlEngineHours = extractEngineHours(html);
    htmlLocation = extractLocation(html, jsonLd);
    htmlImageUrl = extractImage(html, og, jsonLd);
    htmlType = firstMatch(html,
      /(?:boat|vessel|hull)\s*type[^>]*?[:\-]\s*([^<,]{3,30})/i,
      /(?:motor\s*yacht|sailing\s*yacht|catamaran|sportfish|trawler|center\s*console|flybridge|express)/i,
    );
  }

  // Fallback: extract specs from Firecrawl markdown (clean text, much easier to parse)
  const md = fetchResult.markdown;
  if (md && md.length > 20) {
    // Price
    if (!htmlPrice) {
      const pMatch = md.match(/(?:\$|USD\s*)\s*([\d,]+(?:\.\d{2})?)/);
      if (pMatch) {
        const num = parseInt(pMatch[1].replace(/,/g, ""));
        if (num > 1000) { htmlPrice = `$${num.toLocaleString()}`; htmlPriceNum = num; }
      }
      if (!htmlPrice) {
        const askMatch = md.match(/(?:asking|price|listed)[:\s|]*\$?([\d,]+)/i);
        if (askMatch) {
          const num = parseInt(askMatch[1].replace(/,/g, ""));
          if (num > 1000) { htmlPrice = `$${num.toLocaleString()}`; htmlPriceNum = num; }
        }
      }
    }
    // Length — tolerate "LOA", "Length Overall", "Overall Length", markdown pipes/spaces
    if (!htmlLengthFt) {
      const lMatch = md.match(/(?:length\s*overall|overall\s*length|hull\s*length|length|l\.?o\.?a\.?)[:\s|]+(\d+(?:\.\d+)?)\s*(?:ft|feet|foot|')/i)
        ?? md.match(/(\d+(?:\.\d+)?)\s*(?:ft|feet|foot|')[^\n]{0,20}?(?:length|loa|overall)/i)
        ?? md.match(/(?:length\s*overall|overall\s*length|hull\s*length|length|l\.?o\.?a\.?)[:\s|]+(\d+(?:\.\d+)?)\s*m(?:eter|etre)?s?\b/i);
      if (lMatch) {
        const isMeters = /m(?:eter|etre)?s?\b/i.test(lMatch[0]);
        const val = parseFloat(lMatch[1]);
        if (isMeters && val > 3 && val < 200) { htmlLengthM = val; htmlLengthFt = Math.round(val * 3.281 * 10) / 10; }
        else if (val > 10 && val < 500) { htmlLengthFt = val; htmlLengthM = Math.round(val * 0.3048 * 10) / 10; }
      }
    }
    // Beam — tolerate "Beam Overall", "Max Beam", and feet-and-inches
    if (!htmlBeamFt) {
      const fi = parseFeetInches(md, BEAM_LABEL, { min: 3, max: 80 });
      if (fi) { htmlBeamFt = fi; htmlBeamM = ftToM(fi); }
    }
    if (!htmlBeamFt) {
      const bMatch = md.match(/(?:beam\s*overall|overall\s*beam|max(?:imum)?\s*beam|beam|width)[:\s|]+(\d+(?:\.\d+)?)\s*(?:ft|feet|foot|')/i)
        ?? md.match(/(?:beam\s*overall|overall\s*beam|max(?:imum)?\s*beam|beam|width)[:\s|]+(\d+(?:\.\d+)?)\s*m(?:eter|etre)?s?\b/i);
      if (bMatch) {
        const isMeters = /m(?:eter|etre)?s?\b/i.test(bMatch[0]);
        const val = parseFloat(bMatch[1]);
        if (isMeters && val > 1 && val < 30) { htmlBeamM = val; htmlBeamFt = Math.round(val * 3.281 * 10) / 10; }
        else if (val > 3 && val < 80) { htmlBeamFt = val; htmlBeamM = Math.round(val * 0.3048 * 10) / 10; }
      }
    }
    // Speed — maximum / top only. A cruising-speed cell is not max speed.
    if (!htmlSpeed) {
      const sMatch = md.match(/(?:max(?:imum)?|top)\s*speed[:\s|]+(\d+(?:\.\d+)?)\s*(?:knots|kn|kts)?/i);
      if (sMatch) { const v = parseFloat(sMatch[1]); if (v > 3 && v < 80) htmlSpeed = v; }
    }
    // Cabins
    if (!htmlCabins) {
      const cMatch = md.match(/(?:cabins?|staterooms?|berths?)[:\s|]+(\d+)/i)
        ?? md.match(/(\d+)\s*(?:cabin|stateroom|berth)/i);
      if (cMatch) { const v = parseInt(cMatch[1]); if (v > 0 && v < 30) htmlCabins = v; }
    }
    // Guests
    if (!htmlGuests) {
      const gMatch = md.match(/(?:guests?|passengers?|sleeps)[:\s|]+(\d+)/i)
        ?? md.match(/(\d+)\s*(?:guest|passenger|sleeps)/i);
      if (gMatch) { const v = parseInt(gMatch[1]); if (v > 0 && v < 50) htmlGuests = v; }
    }
    // Year
    if (!htmlYear) {
      const yMatch = md.match(/(?:year\s*built|year\s*of\s*manufacture|model\s*year|year)[:\s|]+(\d{4})/i)
        ?? md.match(/(?:built|launched|manufactured|commissioned)\s*(?:in)?\s*[:\-=]?\s*(\d{4})/i);
      if (yMatch) { const v = parseInt(yMatch[1]); if (v >= 1950 && v <= new Date().getFullYear() + 2) htmlYear = v; }
    }
    // Engine
    if (!htmlEngine) {
      const eMatch = md.match(/(?:engines?|power|propulsion|motor)[:\s|]+((?:\d+\s*[×x]\s*)?(?:Cat(?:erpillar)?|Volvo(?:\s*Penta)?|MAN|MTU|Cummins|Yanmar|Mercury|MerCruiser|Yamaha|John\s*Deere|Detroit|Honda|Suzuki)[^,\n|]{3,60})/i)
        ?? md.match(/((?:\d+\s*[×x]\s*)?(?:Cat(?:erpillar)?|Volvo(?:\s*Penta)?|MAN|MTU|Cummins|Yanmar|Mercury|MerCruiser|Yamaha|John\s*Deere|Detroit)[^,\n|]{3,60})/i);
      if (eMatch) htmlEngine = eMatch[1].trim();
    }
    // Engine hours — generator hours masked first; see extractEngineHours.
    // "main engine (8953 hrs.)" is read before the generic hours pattern so
    // a wing clock and "30 hrs ago" cannot win.
    if (!htmlEngineHours) {
      const described = mainEngineHours(md);
      if (described != null) htmlEngineHours = described;
    }
    if (!htmlEngineHours) {
      const hoursText = maskGeneratorHours(md);
      const hMatch = hoursText.match(/engine\s*usage\s*\(\s*hours?\s*\)[^0-9\n]{0,16}(\d[\d,]*)/i)
        ?? hoursText.match(/engine\s*hours?[:\s|]+(\d[\d,]*)/i)
        ?? hoursText.match(/hours?\s*(?:on\s*(?:the\s*)?engines?|of\s*use)[:\s|]+(\d[\d,]*)/i)
        ?? hoursText.match(/(\d[\d,]*)\s*(?:engine\s*)?hours\b/i);
      if (hMatch) { const v = parseInt(hMatch[1].replace(/,/g, "")); if (v > 0 && v < 50000) htmlEngineHours = v; }
    }
    // Range
    if (!htmlRange) {
      const rMatch = md.match(/(?:cruising\s*)?range[:\s|]+(\d[\d,]*)\s*(?:nm|nautical|nmi)/i)
        ?? md.match(/(\d[\d,]*)\s*(?:nm|nautical\s*miles?|nmi)\b/i);
      if (rMatch) { const v = parseInt(rMatch[1].replace(/,/g, "")); if (v > 10 && v < 20000) htmlRange = v; }
    }
    // Location
    if (!htmlLocation || htmlLocation.includes("bgrp.io")) {
      const locMatch = md.match(/(?:location|port|city|marina|berth|lying|currently\s*lying)[:\s|]+([A-Z][a-zA-Z\s,]+(?:,\s*[A-Z]{2})?)/m);
      if (locMatch) { const loc = locMatch[1].trim(); if (loc.length > 2 && loc.length < 60) htmlLocation = loc; }
      // Unlabelled "Fort Lauderdale, Florida" in the listing header.
      if (!htmlLocation) htmlLocation = cityStateLocation(md);
    }
    // Type
    if (!htmlType) {
      const tMatch = md.match(/(?:boat\s*type|vessel\s*type|hull\s*type|type)[:\s|]+([A-Z][A-Za-z\s]{3,30})/)
        ?? md.match(/\b(Motor\s*Yacht|Sailing\s*Yacht|Catamaran|Sportfisher|Sport\s*Fisher|Trawler|Center\s*Console|Express\s*Cruiser|Flybridge|Sport\s*Cruiser|Power\s*Yacht)\b/i);
      if (tMatch) { const t = tMatch[1].trim(); if (t.length > 3 && t.length < 40) htmlType = t; }
    }
    // Name from markdown title
    if (!htmlName || htmlName === "Unknown Yacht") {
      const nameMatch = md.match(/^#\s+(.+)/m);
      if (nameMatch) {
        const n = nameMatch[1].replace(/\s*[-|]\s*(YachtWorld|BoatTrader|boats\.com|Denison|for sale).*$/i, "").trim();
        if (n.length > 3 && n.length < 80) htmlName = n;
      }
    }
    // Builder from markdown
    if (!htmlBuilder) {
      const builderMatch = md.match(/(?:builder|manufacturer|make|brand)[:\s]*([A-Z][a-zA-Z\s&-]+)/im);
      if (builderMatch) { const b = builderMatch[1].trim(); if (b.length > 2 && b.length < 40) htmlBuilder = b; }
    }
  }

  // Clean up garbage location values
  if (htmlLocation && (htmlLocation.includes("bgrp.io") || htmlLocation.includes("detected"))) {
    htmlLocation = null;
  }
  /* "Port & Starboard" was matching the location label "port" and the next
     hyphenated equipment line ("Handrails"). A City, State pair on the page
     is the listing's location; a one-word equipment label is not. */
  const city = cityStateLocation(md ?? "");
  if (city && (!htmlLocation || !/,/.test(htmlLocation))) htmlLocation = city;

  // Validate HTML-extracted fields: reject values that look like code/CSS/JS garbage
  function isClean(val: string | null): boolean {
    if (!val) return false;
    if (val.length > 80) return false;
    if (/[{}<>="\/\\]|function|class=|style=|data-|\.js|\.css|\.jpg|\.png|\.com\/|width|height|padding|margin|display|position|action=|label=|href|src=|react-|select\s/i.test(val)) return false;
    // A long unbroken run of base64-ish characters is an encoded blob, not a
    // spec. This is how the inner bytes of an inline SVG data URI ended up
    // rendering as the engine on a comparison card.
    if (val.length >= 24 && !/\s/.test(val) && /^[A-Za-z0-9+/=]+$/.test(val)) return false;
    return true;
  }

  // Detect if HTML came from a DIFFERENT page (redirect/search results)
  // Lenient: match on builder tokens (any token overlap), and treat model-number
  // mismatch as a WEAK signal only (not a hard fail) — sites often rename or
  // reformat model numbers in their display title.
  const htmlMatchesUrl = (() => {
    if (!htmlBuilder && !htmlName) return true; // no HTML data to validate
    if (!urlData.builder) return true; // no URL builder to compare against
    const urlBuilder = urlData.builder.toLowerCase();
    const hBuilder = (htmlBuilder || "").toLowerCase();
    const hName = (htmlName || "").toLowerCase();

    // Builder token overlap: any meaningful token from URL builder appears in HTML
    const urlTokens = urlBuilder.split(/[\s\-_]+/).filter(t => t.length >= 3);
    const combined = `${hBuilder} ${hName}`;
    const tokenMatch = urlTokens.length === 0
      ? true
      : urlTokens.some(t => combined.includes(t));
    const fullMatch = hBuilder.includes(urlBuilder) || hName.includes(urlBuilder) || urlBuilder.includes(hBuilder);

    return tokenMatch || fullMatch;
  })();

  // If HTML came from wrong page, discard ALL HTML-scraped data
  if (!htmlMatchesUrl) {
    htmlName = null;
    htmlBuilder = null;
    htmlModel = null;
    htmlPrice = null;
    htmlPriceNum = null;
    htmlYear = null;
    htmlLengthFt = null;
    htmlLengthM = null;
    htmlBeamFt = null;
    htmlBeamM = null;
    htmlSpeed = null;
    htmlCabins = null;
    htmlGuests = null;
    htmlRange = null;
    htmlEngine = null;
    htmlEngineHours = null;
    htmlLocation = null;
    // Wipe HTML-extracted image since HTML didn't match — but Firecrawl image/screenshot may still be valid
    htmlImageUrl = null;
    htmlType = null;
  }

  // Validate spec database length against inferred length — if >40% off, it matched a wrong model
  let trustedSpecLengthFt = specData.lengthFt ?? null;
  let trustedSpecLengthM = specData.lengthM ?? null;
  if (inferredLengthFt && trustedSpecLengthFt) {
    const ratio = trustedSpecLengthFt / inferredLengthFt;
    if (ratio > 1.4 || ratio < 0.6) {
      trustedSpecLengthFt = null;
      trustedSpecLengthM = null;
    }
  }

  // Detect if the page is a search/category page (not a listing) — discard AI data if so.
  // Require >=2 strong signals to avoid false positives: the phrase "boats for sale"
  // appears on legitimate listing titles like "YEAR BUILDER 40M for sale".
  const pageText = fetchResult.markdown ?? "";
  const head = pageText.slice(0, 3000);
  const searchSignals = [
    /search\s+results/i,
    /showing\s+\d+\s+(?:of|results|listings)/i,
    /\d+\s+(?:results|listings|matches)\s+found/i,
    /sort\s+by[:\s]/i,
    /filter\s+by[:\s]/i,
    /refine\s+your\s+search/i,
    /no\s+(?:results|listings)\s+(?:found|match)/i,
    /view\s+\d+\s+more\s+(?:boats|listings)/i,
  ];
  const signalCount = searchSignals.reduce((n, r) => n + (r.test(head) ? 1 : 0), 0);
  const isSearchPage = signalCount >= 2;

  // Firecrawl AI extract — only trust if it landed on an actual listing page
  // Sanitize: AI returns 0 for missing numeric fields — treat 0 as null
  const rawAi = (!isSearchPage && fetchResult.firecrawlExtract) ? fetchResult.firecrawlExtract : null;
  const ai = rawAi ? {
    ...rawAi,
    lengthFt: rawAi.lengthFt || null,
    lengthM: rawAi.lengthM || null,
    beamFt: rawAi.beamFt || null,
    beamM: rawAi.beamM || null,
    maxSpeed: rawAi.maxSpeed || null,
    cabins: rawAi.cabins || null,
    guests: rawAi.guests || null,
    range: rawAi.range || null,
    engineHours: rawAi.engineHours || null,
    priceNum: rawAi.priceNum || null,
    year: rawAi.year || null,
  } : null;

  /* Page text the JSON extract is checked against. The extract is a bare
     number, so the generator-hour mask on the regex path never sees it. */
  const hoursEvidence = [fetchResult.markdown ?? "", html ? htmlToText(html) : ""].join("\n");

  // Sanity checks on AI-extracted numeric values
  if (ai) {
    // Beam must be significantly less than length (typically 15-35% of length)
    if (ai.beamFt && ai.lengthFt && ai.beamFt >= ai.lengthFt * 0.5) ai.beamFt = null;
    if (ai.beamM && ai.lengthM && ai.beamM >= ai.lengthM * 0.5) ai.beamM = null;
    // Speed must be reasonable (3-80 knots)
    if (ai.maxSpeed && (ai.maxSpeed < 3 || ai.maxSpeed > 80)) ai.maxSpeed = null;
    // Cabins must be reasonable (1-20)
    if (ai.cabins && (ai.cabins < 1 || ai.cabins > 20)) ai.cabins = null;
    // Range must be reasonable (10-20000 nm)
    if (ai.range && (ai.range < 10 || ai.range > 20000)) ai.range = null;
    // Engine hours (1-50000)
    if (ai.engineHours && (ai.engineHours < 1 || ai.engineHours > 50000)) ai.engineHours = null;
    /* Reject the figure when the page only gives it as generator or genset
       hours (Denison: "generator 21.5 kW - 1052 hours"). A real engine figure
       in the text is kept, and the HTML extractor can still supply a different
       engine-hour number below. */
    ai.engineHours = engineHoursCorroborated(ai.engineHours, hoursEvidence);
  }

  // Await vision extraction (kicked off in parallel earlier)
  const vision = await visionPromise;

  /* The page as plain text, computed once: both the sold check and the Jev
     verification need it, and stripping a large listing page's markup is not
     free. */
  const pageAsText = html ? htmlToText(html) : "";

  // Merge priority: Vision (Claude Haiku on screenshot) > Firecrawl AI extract > HTML scraped > validated spec database > inferred > URL-parsed > profile > defaults
  const mergedLengthFt = vision?.lengthFt ?? ai?.lengthFt ?? htmlLengthFt ?? trustedSpecLengthFt ?? inferredLengthFt ?? urlData.lengthFt ?? null;
  const mergedLengthM = vision?.lengthM ?? ai?.lengthM ?? htmlLengthM ?? trustedSpecLengthM ?? (mergedLengthFt ? ftToM(mergedLengthFt) : null) ?? urlData.lengthM ?? null;

  /* What the LISTING said, per field, before any of our own estimates are
     allowed to fill the gap. Kept separate so the payload can declare which
     figures came from the broker and which are ours: a visitor comparing two
     boats has no way to tell a published 4.2 m beam from one we computed as
     23% of the length, and the two do not deserve equal weight. */
  /* Visible page text only. Model JSON is not evidence. */
  const pageEvidence = [pageTitle ?? "", md ?? "", pageAsText].join("\n");
  const maxYear = new Date().getFullYear() + 2;
  /* URL slug, the labelled Year cell, then the title. A model year that
     disagrees with any of those is the model's year, not the listing's. */
  const evidenceYear =
    cleanYear(urlData.year ?? null, maxYear) ??
    labelledYear(pageEvidence, maxYear) ??
    yearFromTitle(pageTitle, maxYear) ??
    yearFromTitle(md ?? null, maxYear);
  const listingYear = evidenceYear ?? cleanYear(vision?.year || ai?.year || htmlYear || null, maxYear);

  /* Feet-and-inches parsed from the page beat a model figure that rounded
     the inches off (15 ft instead of 15 ft 5 in) or invented a beam. */
  const parsedBeam = pageBeamFeet(pageEvidence);
  const listingBeamFt = parsedBeam ?? htmlBeamFt ?? vision?.beamFt ?? ai?.beamFt ?? null;
  const listingBeamM = parsedBeam != null ? ftToM(parsedBeam) : (htmlBeamM ?? vision?.beamM ?? ai?.beamM ?? null);
  const specLengthFt = htmlLengthFt ?? urlData.lengthFt ?? null;
  const extractedLengthFt = vision?.lengthFt ?? ai?.lengthFt ?? null;
  const statedLengthFt =
    htmlLengthFt
    ?? (urlData.lengthFt != null && valueStatedOnPage("lengthFt", urlData.lengthFt, pageEvidence) ? urlData.lengthFt : null)
    ?? (extractedLengthFt != null && valueStatedOnPage("lengthFt", extractedLengthFt, pageEvidence) ? extractedLengthFt : null)
    ?? (inferredLengthFt != null && valueStatedOnPage("lengthFt", inferredLengthFt, pageEvidence) ? inferredLengthFt : null);
  /* No Boat Details table: keep the extract's length (or the model number
     it agrees with) and say so. The verifier must not turn that into N/A. */
  const lengthDecision = lengthWhenPageHasNoSpecTable({
    hasSpecTable: pageHasSpecSection(pageEvidence),
    statedFt: statedLengthFt,
    extractedFt: extractedLengthFt,
    modelFt: inferredLengthFt,
  });
  const approximateLengthFt = lengthDecision.approximate ? lengthDecision.lengthFt : null;
  /* Beam stays a fact only when the page states it. An extract beam is shown
     as approximate only when a second figure (the builder profile) agrees. */
  const approximateBeam = approximateBeamFt(
    parsedBeam ?? htmlBeamFt,
    vision?.beamFt ?? ai?.beamFt ?? null,
    profileData.beamFt ?? null,
  );
  const listingLengthFt = vision?.lengthFt ?? ai?.lengthFt ?? specLengthFt; // a slug that states "54ft" is the listing talking
  const rawSpeed = vision?.maxSpeed ?? ai?.maxSpeed ?? htmlSpeed ?? null;
  const listingSpeed = rawSpeed != null && valueStatedOnPage("maxSpeed", rawSpeed, pageEvidence) ? rawSpeed : null;
  const specCabins = cabinCountFromText(pageEvidence)
    ?? (htmlCabins != null && valueStatedOnPage("cabins", htmlCabins, pageEvidence) ? htmlCabins : null);
  const aiCabins = vision?.cabins ?? ai?.cabins ?? null;
  const listingCabins = specCabins
    ?? (aiCabins != null && valueStatedOnPage("cabins", aiCabins, pageEvidence) ? aiCabins : null);
  const aiGuests = vision?.guests ?? ai?.guests ?? null;
  const listingGuests =
    (htmlGuests != null && valueStatedOnPage("guests", htmlGuests, pageEvidence) ? htmlGuests : null)
    ?? (aiGuests != null && valueStatedOnPage("guests", aiGuests, pageEvidence) ? aiGuests : null);
  const rawRange = vision?.range ?? ai?.range ?? htmlRange ?? null;
  const listingRange = rawRange != null && valueStatedOnPage("range", rawRange, pageEvidence) ? rawRange : null;
  const modelEngine = (vision?.engine && vision.engine.length > 2 ? vision.engine : null)
    ?? (ai?.engine && ai.engine !== "various" && ai.engine.length > 2 ? ai.engine : null)
    ?? (isClean(htmlEngine) ? htmlEngine : null);
  /* Spec-table make / model / hp beat free text. "160hp" taken from a
     "160-amp" alternator is not horsepower. */
  const pageEngine = engineFromListing(pageEvidence);
  const listingEngine = pageEngine ?? stripAmpHorsepower(modelEngine, pageEvidence);
  const listingType = vision?.type || ai?.type || (isClean(htmlType) ? htmlType : null) || null;

  // Final sanity: beam should always be < length
  let finalBeamFt = listingBeamFt ?? specData.beamFt ?? profileData.beamFt ?? null;
  let finalBeamM = listingBeamM ?? specData.beamM ?? profileData.beamM ?? null;
  if (finalBeamFt && mergedLengthFt && finalBeamFt >= mergedLengthFt * 0.5) {
    finalBeamFt = null; finalBeamM = null;
  }

  // Build the name: prefer Vision > AI extract > HTML > URL-parsed
  const finalName = (() => {
    if (vision?.name && vision.name.length > 3 && !/boats?\s+for\s+sale|search|results|browse/i.test(vision.name)) return vision.name;
    if (ai?.name && ai.name.length > 3 && !/boats?\s+for\s+sale|search|results|browse/i.test(ai.name)) return ai.name;
    if (htmlName && htmlName !== "Unknown Yacht" && htmlName.length > 5 &&
        isClean(htmlName) && !/yacht sales|boats for sale|not found|error|^boats?$/i.test(htmlName)) {
      return htmlName;
    }
    if (urlData.name) return urlData.name;
    const parts = [listingYear ?? urlData.year, urlData.builder, urlData.model].filter(Boolean);
    return parts.length > 0 ? parts.join(" ") : "Unknown Yacht";
  })();
  const named = (() => {
    if (!listingYear) return finalName;
    const found = finalName.match(/\b(19[5-9]\d|20[0-4]\d)\b/);
    if (!found || Number(found[1]) === listingYear) return finalName;
    return finalName.replace(found[0], String(listingYear));
  })();

  /* Price comes from the listing or not at all.
     There used to be a $/ft × depreciation estimator here for "price on
     request" listings. It had to go. The comparison marks the cheaper boat
     with a green "(lower)" badge computed from priceNum, so an invented price
     did not merely display a wrong number — it decided which vessel looked
     like better value. It was also wildly wrong at the top of the range: the
     brackets stop at $15k/ft, which valued a 131 ft Benetti Oasis at $1.7M
     against a real market around $28M, and rendered that as the "lower" price
     beside a genuine asking figure.
     A labelled guess is still a guess. "Price on request" is the truth, and it
     leaves priceNum null so the comparison declines to pick a winner. */
  const rawPrice = vision?.price ?? ai?.price ?? htmlPrice ?? null;
  const rawPriceNum = vision?.priceNum ?? ai?.priceNum ?? htmlPriceNum ?? null;
  const finalPriceNum =
    typeof rawPriceNum === "number" && Number.isFinite(rawPriceNum) && rawPriceNum > 0
      ? rawPriceNum
      : null;

  /* A sold boat's last price is not an asking price.
     Denison's 2018 Azimut 55S sold in 2019 and the page still shows
     $1,190,000. Imported as the asking price it sat on a comparison card
     beside live listings, where the tool's green "(lower)" badge reads it as
     a real offer — the one figure a buyer acts on. Carry the old number as
     `lastAskingPrice` so nothing is hidden, but `price` says "Sold" and
     priceNum is 0 so no comparison can treat it as money on the table.

     The override is applied at the very END of the pipeline, not here: the
     0 is a sentinel meaning "not for sale", and the sanity pass and the
     not-a-listing guard both test price against null. Zeroing early made a
     sold page look like it had a published price to every one of them. */
  const statusText = [pageTitle ?? "", md ?? "", pageAsText]
    .join("\n").slice(0, 20000);
  const isSold = soldListingPage(statusText);

  /* Not a single vessel listing — say so instead of returning a card, and
     say so before any photo is stored. AI-extracted length, year, or price
     do not count: the year, price, or make has to be printed in the page,
     and the page has to carry a listing signal (asking price, LOA, a listing
     id, or a marketplace listing URL). example.com and an encyclopedia
     article fail that test even when the model invents a complete boat. */
  const evidenceBuilder =
    vision?.builder || ai?.builder || (isClean(htmlBuilder) ? htmlBuilder : null) || urlData.builder || null;
  const evidenceText = [pageTitle ?? "", md ?? "", pageAsText].join("\n");
  if (!sourceBacksListing({
    url,
    text: evidenceText,
    year: listingYear,
    priceNum: finalPriceNum,
    builder: evidenceBuilder,
  })) {
    throw new ScrapeError("not_listing");
  }
  const asking = normalizeAskingPrice(rawPrice, finalPriceNum);

  let finalImageUrl: string | null = null;
  try {
    finalImageUrl = await resolveYachtPhoto(await photoBucket(), url, [
      fetchResult.firecrawlImageUrl, ai?.imageUrl, htmlImageUrl,
      ...photosFromHtml(html ?? '', url),
    ]);
  } catch (error) {
    console.error('[scrape-yacht] Photo storage unavailable', error instanceof Error ? error.message : 'unknown');
  }


  const finalType = listingType || specData.type || profileData.type || null;
  const finalSpeed = listingSpeed ?? specData.maxSpeed ?? profileData.maxSpeed ?? null;
  const finalCabins = listingCabins ?? ((specData.cabins && (specData.cabins > 1 || (mergedLengthFt ?? 0) < 50)) ? specData.cabins : null) ?? profileData.cabins ?? null;
  const finalGuests = listingGuests ?? ((specData.guests && (specData.guests > 1 || (mergedLengthFt ?? 0) < 50)) ? specData.guests : null) ?? profileData.guests ?? null;
  const finalRange = listingRange ?? specData.range ?? profileData.range ?? null;
  const finalEngine = listingEngine ?? specData.engine ?? profileData.engine ?? null;

  /* Declare every field we filled ourselves. A value counts as estimated
     when the listing was silent and the figure came from a builder profile,
     the generic model spec database, or a length inferred from a model
     number. */
  const estimatedFields: EstimatedField[] = [];
  const note = (field: EstimatedField, fromListing: unknown, merged: unknown) => {
    if (merged !== null && merged !== undefined && (fromListing === null || fromListing === undefined)) {
      estimatedFields.push(field);
    }
  };
  note("beam", listingBeamFt ?? listingBeamM, finalBeamFt ?? finalBeamM);
  note("length", listingLengthFt, mergedLengthFt);
  note("maxSpeed", listingSpeed, finalSpeed);
  note("cabins", listingCabins, finalCabins);
  note("guests", listingGuests, finalGuests);
  note("range", listingRange, finalRange);
  note("engine", listingEngine, finalEngine);
  note("type", listingType, finalType);
  /* "year" is in the contract's key list but never estimated here: every
     source we take a year from (vision, Firecrawl, HTML, the URL slug) is
     the listing talking. Nothing fabricates one. */

  const draft: ScrapedYacht = nullUnsupportedPageSpecs({
    name: named,
    builder: vision?.builder || ai?.builder || (isClean(htmlBuilder) ? htmlBuilder : null) || urlData.builder || null,
    model: vision?.model || ai?.model || (isClean(htmlModel) ? htmlModel : null) || urlData.model || null,
    type: finalType,
    year: listingYear,
    price: asking.price,
    priceNum: asking.priceNum,
    ...(asking.priceLabel ? { priceLabel: asking.priceLabel } : {}),
    lengthFt: approximateLengthFt ?? mergedLengthFt,
    lengthM: approximateLengthFt != null ? ftToM(approximateLengthFt) : mergedLengthM,
    beamFt: finalBeamFt,
    beamM: finalBeamM,
    maxSpeed: finalSpeed,
    cabins: finalCabins,
    guests: finalGuests,
    range: finalRange,
    engine: finalEngine,
    engineHours: (() => {
      const described = mainEngineHours(pageEvidence);
      if (described != null) return described;
      const pageHours = htmlEngineHours != null && valueStatedOnPage("engineHours", htmlEngineHours, pageEvidence) ? htmlEngineHours : null;
      const modelHours = engineHoursCorroborated(vision?.engineHours, hoursEvidence) ?? ai?.engineHours ?? null;
      const statedModel = modelHours != null && valueStatedOnPage("engineHours", modelHours, pageEvidence) ? modelHours : null;
      return pageHours ?? statedModel;
    })(),
    location: cleanLocation(vision?.location && !/various|multiple/i.test(vision.location) ? vision.location : null)
      ?? cleanLocation(ai?.location && !/various|multiple/i.test(ai.location) ? ai.location : null)
      ?? cleanLocation(isClean(htmlLocation) ? htmlLocation : null)
      ?? null,
    imageUrl: finalImageUrl,
    source,
    url,
    flags: [],
    confidence: "high",
    ...(estimatedFields.length ? { estimatedFields } : {}),
  }, pageEvidence);
  if (approximateBeam != null) {
    draft.beamFt = approximateBeam;
    draft.beamM = ftToM(approximateBeam);
  }

  // Jev verification: ask, per field, whether the page text supports,
  // contradicts, or is silent on the merged value. An AI "not stated" or
  // contradiction drops a model value only when the page text does not state
  // it either. Spec-row values are kept. A wrong builder is still cleared.
  const verifyFlags: string[] = [];
  let verified: ScrapedYacht = draft;
  const verifyText = md ?? (pageAsText || null);
  if (jevAvailable() && verifyText && verifyText.length > 200) {
    const result = await jev(buildVerifyState(draft, verifyText, pageTitle, url), buildVerifyQuestions(draft), "scrape-verify");
    if (result) {
      const specValues: NonNullable<VerifyContext["specValues"]> = {};
      if (evidenceYear != null) specValues.year = evidenceYear;
      if (specLengthFt != null) specValues.lengthFt = specLengthFt;
      else if (approximateLengthFt != null) specValues.lengthFt = approximateLengthFt;
      if (parsedBeam != null) specValues.beamFt = parsedBeam;
      else if (htmlBeamFt != null) specValues.beamFt = htmlBeamFt;
      else if (approximateBeam != null) specValues.beamFt = approximateBeam;
      if (htmlSpeed != null && valueStatedOnPage("maxSpeed", htmlSpeed, pageEvidence)) specValues.maxSpeed = htmlSpeed;
      if (specCabins != null) specValues.cabins = specCabins;
      if (pageEngine) specValues.engine = pageEngine;
      if (htmlRange != null && valueStatedOnPage("range", htmlRange, pageEvidence)) specValues.range = htmlRange;
      const outcome = applyVerification(draft, result.answers as Parameters<typeof applyVerification>[1], {
        pageText: pageEvidence,
        specValues,
      });
      verified = outcome.record;
      verifyFlags.push(...outcome.flags);
      if (outcome.identityContradicted) verified.confidence = "low";
      console.log("[scrape-verify]", JSON.stringify(outcome.verdicts));
    }
  }

  const host = (() => { try { return new URL(url).hostname; } catch { return null; } })();
  const checked = runSanityChecks(verified, {
    inferredLengthFt,
    urlLengthFt: urlData.lengthFt ?? null,
    urlYear: urlData.year ?? null,
    host,
    pageTitle,
    sourceUrl: url,
  });

  const result = verifyFlags.length === 0
    ? checked
    : {
        ...checked,
        flags: [...verifyFlags, ...checked.flags],
        confidence: checked.confidence === "high" ? "medium" as const : checked.confidence,
      };

  /* Sold last: every null-sensitive check upstream has now run against the
     real published price. A missing asking price is null plus a label, never
     the string "null" or an empty string. */
  applyListingStatus(result, isSold);
  if (result.listingStatus !== "sold" && !(typeof result.priceNum === "number" && result.priceNum > 0)) {
    result.price = null;
    result.priceNum = null;
    result.priceLabel = "Price on Request";
  }
  const approx: string[] = [];
  if (
    approximateLengthFt != null &&
    result.lengthFt != null &&
    Math.abs(result.lengthFt - approximateLengthFt) < 0.05 &&
    !valueStatedOnPage("lengthFt", result.lengthFt, pageEvidence)
  ) approx.push("length");
  if (
    approximateBeam != null &&
    result.beamFt != null &&
    parsedBeam == null &&
    Math.abs(result.beamFt - approximateBeam) < 0.05
  ) approx.push("beam");
  if (approx.length) result.approx = approx;
  return result;
}

/* ------------------------------------------------------------------ */
/*  Post-merge sanity / cross-validation pass                          */
/* ------------------------------------------------------------------ */

/**
 * Defends against the failure mode where the vision/AI extractor confidently
 * returns wrong numbers (hallucinated, mis-OCR'd, or pulled from the wrong
 * row). For each field we apply two checks:
 *
 *   1. Plausibility bounds — values outside what's physically reasonable for
 *      a yacht listing get nulled and flagged.
 *   2. Cross-source consistency — when we have an independent anchor (e.g.
 *      length inferred from the model number "Everglades 435" → 43.5 ft),
 *      a large disagreement with the extracted length means we trust the
 *      anchor and flag the field for human review.
 *
 * Anything we adjust gets recorded in `flags`. The frontend renders a
 * "Needs review" banner whenever flags.length > 0, so the user knows to
 * sanity-check the card before sharing it with a client.
 */
export function hostBrandTokens(host: string | null): string[] {
  if (!host) return [];
  const GENERIC = new Set([
    "com","net","org","co","uk","us","io","ca","au","biz","info","www","the",
  ]);
  return host
    .toLowerCase()
    .split(".")
    .filter((label) => label.length > 2 && !GENERIC.has(label));
}

/** Normalise for comparison: "YachtWay" and "yacht-way" both become "yachtway". */
function squash(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * True when a candidate vessel name is really the website's own brand.
 *
 * This is the failure that put "YachtWay" on a comparison card as though it
 * were the boat: the page title on a thin listing is often just the site name,
 * and the existing phrase blocklist ("boats for sale", "search"…) cannot know
 * what any given site is called. Deriving the brand from the hostname covers
 * every site without a hand-maintained list.
 */
export function isSiteBrandName(name: string | null, host: string | null): boolean {
  if (!name) return false;
  const n = squash(name);
  if (!n) return false;
  return hostBrandTokens(host).some(
    (tok) => n === squash(tok) || n === squash(tok) + "yachts" || n === squash(tok) + "yacht",
  );
}

/**
 * Highest speed worth believing for a hull of a given length. A 145 ft
 * tri-deck reported at 80 knots is not a fast yacht, it is a number scraped
 * off the wrong part of the page.
 */
export function maxPlausibleSpeed(
  lengthFt: number | null,
  type?: string | null,
): number {
  /* A sailing yacht is bounded by hull speed, not horsepower. A 44 ft cruiser
     does about 7 knots and motors at about the same, so the planing-hull
     ceilings below are meaningless for her — they let "56 knots" onto a Hunter
     44's card. Nothing under sail in a brokerage listing exceeds ~20 kn. */
  if (type && /sail|sloop|ketch|yawl|catamaran\s*sail|schooner/i.test(type)) return 20;

  // With no length there is nothing to sanity-check against, so hold the line
  // at roughly the fastest thing a brokerage actually lists.
  if (lengthFt === null) return 60;
  if (lengthFt < 50) return 70;
  if (lengthFt < 80) return 55;
  if (lengthFt < 120) return 45;
  return 35;
}

/**
 * True when the "top speed" is really the engine's horsepower.
 *
 * "1x Yanmar 4JH4E 56hp" alongside maxSpeed 56 is not a coincidence — the
 * extractor grabbed the same number twice. Any speed that reappears as a
 * horsepower figure in the engine string is discarded rather than shown.
 */
export function speedIsEnginePower(
  maxSpeed: number | null,
  engine: string | null,
): boolean {
  if (maxSpeed === null || !engine) return false;
  const hp = [...engine.matchAll(/(\d{2,4})\s*(?:hp|bhp|horsepower)\b/gi)].map((m) =>
    parseInt(m[1], 10),
  );
  return hp.includes(Math.round(maxSpeed));
}

export function runSanityChecks(
  y: ScrapedYacht,
  ctx: {
    inferredLengthFt: number | null;
    urlLengthFt: number | null;
    urlYear: number | null;
    host?: string | null;
    pageTitle?: string | null;
    sourceUrl?: string | null;
  },
): ScrapedYacht {
  const flags: string[] = [];

  // The site's own brand is not the name of a boat. Note it now, but rebuild
  // the replacement at the very end — the year and other fields it draws on
  // have not been validated yet at this point.
  const brandName = isSiteBrandName(y.name, ctx.host ?? null) ? y.name : null;

  // Length cross-check against URL-derived anchor (model number).
  const anchorFt = ctx.urlLengthFt ?? ctx.inferredLengthFt;
  if (anchorFt && y.lengthFt) {
    const ratio = y.lengthFt / anchorFt;
    // > 40% off in either direction is too much variance to ignore.
    if (ratio < 0.6 || ratio > 1.4) {
      flags.push(
        `length: extracted ${y.lengthFt.toFixed(1)} ft conflicts with model-derived ${anchorFt.toFixed(1)} ft — preferred model-derived value`,
      );
      y.lengthFt = anchorFt;
      y.lengthM = Math.round(anchorFt * 0.3048 * 10) / 10;
    }
  }

  // Plausibility bounds: drop values that no real yacht listing would show.
  if (y.lengthFt !== null && (y.lengthFt < 12 || y.lengthFt > 600)) {
    flags.push(`length: implausible value ${y.lengthFt} ft — discarded`);
    y.lengthFt = null;
    y.lengthM = null;
  }
  if (y.beamFt !== null && y.lengthFt !== null) {
    const ratio = y.beamFt / y.lengthFt;
    if (ratio < 0.15 || ratio > 0.55) {
      flags.push(`beam: ${y.beamFt} ft is outside 15–55% of length — discarded`);
      y.beamFt = null;
      y.beamM = null;
    }
  }
  // The engine's horsepower is not the boat's top speed.
  if (speedIsEnginePower(y.maxSpeed, y.engine)) {
    flags.push(
      `maxSpeed: ${y.maxSpeed} kn is the engine's horsepower read twice ("${y.engine}") — discarded`,
    );
    y.maxSpeed = null;
  }

  const speedCap = maxPlausibleSpeed(y.lengthFt, y.type);
  if (y.maxSpeed !== null && (y.maxSpeed < 4 || y.maxSpeed > speedCap)) {
    flags.push(
      `maxSpeed: ${y.maxSpeed} kn is not plausible for a ${y.lengthFt ? `${Math.round(y.lengthFt)} ft ` : ""}${y.type ? `${y.type.toLowerCase()} ` : "hull "}(cap ${speedCap} kn) — discarded`,
    );
    y.maxSpeed = null;
  }
  if (y.range !== null && (y.range < 30 || y.range > 12000)) {
    flags.push(`range: ${y.range} nm is outside 30–12,000 nm — discarded`);
    y.range = null;
  }
  // A 40-something-foot outboard center-console with > 1500 nm range is
  // unrealistic — that pattern is almost always the prompt-example leak
  // ("range of 2,800nm") sneaking through.
  const looksOutboard = (y.engine ?? "").toLowerCase().match(/\b(yamaha|mercury|suzuki|honda|outboard|f\d{3})\b/);
  const isCenterConsole = (y.type ?? "").toLowerCase().includes("center console");
  if (y.range !== null && y.range > 1500 && (looksOutboard || isCenterConsole) && (y.lengthFt ?? 0) < 60) {
    flags.push(`range: ${y.range} nm is unrealistic for an outboard / center-console under 60 ft — discarded`);
    y.range = null;
  }
  if (y.engineHours !== null && (y.engineHours < 0 || y.engineHours > 60000)) {
    flags.push(`engineHours: ${y.engineHours} is outside 0–60,000 — discarded`);
    y.engineHours = null;
  }
  if (y.year !== null || ctx.urlYear != null || ctx.pageTitle) {
    const currentYear = new Date().getFullYear();
    const evidenceYear =
      ctx.urlYear ??
      yearFromTitle(ctx.pageTitle ?? null, currentYear + 2);
    if (evidenceYear != null && y.year !== evidenceYear) {
      flags.push(
        `year: ${y.year ?? "none"} differs from the year in the listing URL or title (${evidenceYear}) — used ${evidenceYear}`,
      );
      y.year = evidenceYear;
    }
  }
  if (y.year !== null) {
    const currentYear = new Date().getFullYear();
    if (y.year < 1900 || y.year > currentYear + 2) {
      flags.push(`year: ${y.year} is outside 1900–${currentYear + 2} — discarded`);
      y.year = null;
    } else if (y.year >= currentYear) {
      /* A current-or-future model year is legitimate for a new boat, but it is
         also exactly what a footer copyright line looks like — that is how a
         2002 Christensen came back as a 2026. Believe it only when the year is
         corroborated somewhere that describes the vessel: the URL slug or the
         page title. A genuine new-model listing says so in both. */
      const corroborated =
        ctx.urlYear === y.year ||
        (ctx.pageTitle ?? "").includes(String(y.year)) ||
        (ctx.sourceUrl ?? "").includes(String(y.year));
      if (!corroborated) {
        flags.push(
          `year: ${y.year} appears only in page furniture (likely a copyright line), not in the title or URL — discarded`,
        );
        y.year = null;
      }
    }
  }

  /* Near-zero hours on a boat that is not nearly new is a mis-read, not a
     barely-used vessel. A 2002 hull reported at 24 hours is the scraper
     picking up an unrelated number. */
  if (y.engineHours !== null && y.year !== null) {
    const age = new Date().getFullYear() - y.year;
    if (age > 5 && y.engineHours < 100) {
      flags.push(
        `engineHours: ${y.engineHours} hrs is not credible on a ${y.year} vessel — discarded`,
      );
      y.engineHours = null;
    }
  }
  if (y.cabins !== null && (y.cabins < 0 || y.cabins > 30)) {
    flags.push(`cabins: ${y.cabins} is outside 0–30 — discarded`);
    y.cabins = null;
  }
  if (y.guests !== null && (y.guests < 0 || y.guests > 100)) {
    flags.push(`guests: ${y.guests} is outside 0–100 — discarded`);
    y.guests = null;
  }

  /* If none of length, price or year could be read, this page did not parse as
     a single vessel listing — it is a model/marketing/search page. Whatever
     isolated numbers did come back are noise scraped from unrelated copy (that
     is where "80 knots" and "24 engine hours" came from on a 145 ft tri-deck).
     Showing one plausible-looking number next to a row of N/A invites more
     trust than the page has earned, so they all go. */
  if (y.lengthFt === null && y.priceNum === null && y.year === null) {
    const dropped: string[] = [];
    const speculative = ["maxSpeed", "engineHours", "range", "cabins", "guests", "beamFt", "beamM"] as const;
    for (const f of speculative) {
      if (y[f] !== null && y[f] !== undefined) { dropped.push(f); (y[f] as unknown) = null; }
    }
    flags.push(
      dropped.length
        ? `page did not read as a single vessel listing — discarded unsupported ${dropped.join(", ")}`
        : `page did not read as a single vessel listing`,
    );
  }

  // Now that every field has been validated, rebuild a name if the scraper
  // had handed us the website's own brand.
  if (brandName !== null) {
    const rebuilt = [y.year, y.builder, y.model].filter(Boolean).join(" ").trim();
    flags.push(
      `name: "${brandName}" is the website's own name, not the vessel — ${rebuilt ? `replaced with "${rebuilt}"` : "no vessel name could be read"}`,
    );
    y.name = rebuilt || "Unknown listing";
  }

  /* A price we calculated from length and age is a guess, not an asking price.
     It was previously counted as a filled critical field, so a listing whose
     price we invented could report "high confidence, no flags" — the card then
     showed a dollar figure with no hint it was ours. On big hulls the formula
     is off by an order of magnitude, which next to a real asking price reads
     as a bargain. Always flag it. */
  const priceWasEstimated = typeof y.price === "string" && /\(estimated\)/i.test(y.price);
  if (priceWasEstimated) {
    flags.push(
      `price: no asking price was published — ${y.price} is our own estimate from length and age, not the broker's figure`,
    );
  }

  // Critical-field coverage → coarse confidence rollup.
  const critical = [y.lengthFt, y.year, y.priceNum, y.engine, y.location];
  const filled = critical.filter((v) => v !== null && v !== undefined && v !== "").length;
  let confidence: ScrapedYacht["confidence"];
  if (flags.length === 0 && filled >= 4) confidence = "high";
  else if (flags.length <= 1 && filled >= 3) confidence = "medium";
  else confidence = "low";

  /* The card keys its warning banner off `flags`, so a low-confidence result
     with an empty flags array renders as though nothing were wrong — which is
     how a page that yielded almost no real data still looked presentable.
     Low confidence must always carry a reason the reader can see. */
  if (confidence === "low" && flags.length === 0) {
    flags.push(
      `only ${filled} of ${critical.length} key fields could be read from this page — treat every value as unconfirmed`,
    );
  }

  return { ...y, flags, confidence };
}

/* ------------------------------------------------------------------ */
/*  API Handler                                                        */
/* ------------------------------------------------------------------ */

/**
 * Stamp `listingStatus` and, when sold, move the published figure out of
 * `price` into `lastAskingPrice`.
 *
 * Shared by the scraped path and the official-feed path so a sold boat can
 * never reach a comparison card with its last price presented as an asking
 * price, whichever source it arrived from.
 */
function applyListingStatus(data: Partial<ScrapedYacht>, sold: boolean): void {
  data.listingStatus = sold ? "sold" : "active";
  if (!sold) return;
  if (typeof data.price === "string" && data.price && !/^sold$/i.test(data.price)) {
    data.lastAskingPrice = data.price;
  }
  data.price = "Sold";
  data.priceNum = 0;
  delete data.priceLabel;
}

/** The contract error body + status for a code. */
function errorResponse(code: ErrorCode, message = ERROR_MESSAGE[code]) {
  return NextResponse.json(
    { error: message, code },
    { status: ERROR_STATUS[code], headers: { "Cache-Control": "no-store" } },
  );
}

/** How long a cached scrape may stand in for a live import. */
export const SCRAPE_FRESH_MS = 24 * 60 * 60 * 1000;
export const SCRAPED_AT_HEADER = "x-scraped-at";

/**
 * True when this cached response was scraped less than 24 hours ago.
 * A missing or unreadable stamp is stale: re-importing it must refresh the
 * price and name rather than repeat them.
 */
export function cachedScrapeIsFresh(headers: Headers, now = Date.now()): boolean {
  const raw = headers.get(SCRAPED_AT_HEADER);
  if (!raw) return false;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return false;
  return t <= now + 60_000 && now - t < SCRAPE_FRESH_MS;
}

export async function GET(request: NextRequest) {
  const url = request.nextUrl.searchParams.get("url");

  if (!url) {
    return NextResponse.json(
      { error: "Missing url parameter", code: "invalid_url" },
      { status: 400 },
    );
  }

  if (url.length > MAX_LISTING_URL_LENGTH) {
    return errorResponse("invalid_url");
  }

  /* URL validation + SSRF protection. The route used to carry its own short
     block list, which missed an IPv6 ULA — https://[fd00::1]/x went through
     to the fetch chain. assertPublicHttpUrl is the stricter shared check
     already used by every provider and the image proxy, so there is one
     list to maintain rather than two that disagree. */
  let parsed: URL;
  try {
    parsed = assertPublicHttpUrl(url);
  } catch {
    return errorResponse("invalid_url");
  }
  // Listings are https in 2026; plain http is either a typo or a downgrade.
  if (parsed.protocol !== "https:") {
    return errorResponse("invalid_url");
  }

  /* Our own fleet pages are answered from our own records. Self-fetching
     grayyachts.com returns the deployed shell before the route renders,
     which is how /fleet/journey imported as "Hostinger Horizons" with every
     spec null. */
  const own = ownFleetListing(parsed.href);
  /* Any other URL of ours is refused rather than scraped: self-fetching
     returns the deployed shell, so `/fleet` or `/` would import as a
     nameless card — the "Hostinger Horizons" bug by a neighbouring path. */
  if ((own && !own.found) || (!own && isOwnUrl(parsed.href))) {
    return errorResponse("not_listing");
  }
  if (own?.found) {
    // The module returns the whole payload; the handler does not reshape it.
    const record: ScrapedYacht = own.record;
    return NextResponse.json(record, {
      headers: { "Cache-Control": "public, max-age=300, s-maxage=86400" },
    });
  }

  // Shared edge cache: a yacht's specs don't change minute-to-minute, so
  // there's no point re-paying Firecrawl + Anthropic for every user that
  // looks at the same listing. With 24h caching, 20 concurrent users on the
  // same URL = 1 upstream scrape, 19 instant cache hits. Skipped on local
  // dev where caches.default is absent.
  const edgeCache: Cache | undefined = (globalThis as unknown as {
    caches?: { default?: Cache };
  }).caches?.default;
  /* Bump when extraction or sanity logic changes. The cache holds responses
     for 24h keyed on the request URL, so without a version in the key a fix
     shipped today would keep serving yesterday's bad payload for a full day —
     which is exactly how a corrected listing would still look broken.
     v2: reject site-brand names, uncorroborated years, implausible speeds,
         and isolated numbers on pages that are not single listings.
     v3: sail-aware speed ceiling, and reject a top speed that is really the
         engine's horsepower read twice.
     v7: Firecrawl v2, typed error codes, sold detection, estimatedFields.
     v8: JSON-extract engine hours are cross-checked against generator hours,
         and site-wide share images are not listing photos.
     v9: cache keys use the canonical listing URL (www, tracking params, hash,
         trailing slash). A cached scrape older than 24h is fetched again;
         refresh=1 and retry=1 bypass the cache.
     v10: page year, spec-table engine, and feet-and-inches beam beat the
         model. Numeric specs the page does not state are null.
     v11: an AI "not stated" verdict drops a value only when the page text
         does not state it either. Spec-row values are kept.
     v12: boats.com pages with no spec accordion keep an approximate length,
         the main engine (not the wing), and description hours. */
  const SCRAPE_LOGIC_VERSION = 12;
  /* Key on the canonical listing URL and the version alone. Keying on the
     whole request URL let any extra query value (`&cb=12345`) mint a fresh
     key and bypass the shared cache, so a caller could make every request
     pay Firecrawl + Claude. `retry=1` and `refresh=1` are the intentional
     bypasses. www and the apex host share one entry. */
  let identity = parsed.href;
  try { identity = canonicalListingUrl(parsed.href); } catch { /* parsed.href is already valid */ }
  const cacheKey = new Request(
    `https://scrape-yacht.cache/v${SCRAPE_LOGIC_VERSION}?url=${encodeURIComponent(identity)}`,
    { method: "GET" },
  );
  const forceRefresh =
    request.nextUrl.searchParams.get("retry") === "1" ||
    request.nextUrl.searchParams.get("refresh") === "1";
  if (edgeCache && !forceRefresh) {
    const cached = await edgeCache.match(cacheKey);
    if (cached && cachedScrapeIsFresh(cached.headers)) return cached;
  }

  // Every uncached scrape pays Firecrawl + Claude vision and writes to R2, so
  // the per-IP limit sits after the free paths (validation errors, edge-cache
  // hits) and before the first upstream call. Shared KV counter; see
  // src/lib/rate-limit.ts.
  const rl = await rateLimited(clientIp(request), SCRAPE_LIMIT);
  if (rl.limited) return rateLimitResponse(rl, ERROR_MESSAGE.rate_limited);

  try {
    // Configured official feed takes priority. Absent credentials make no request.
    let official = null;
    try { official = await fetchBoatsGroupListing(url); }
    catch { console.warn("[scrape-yacht] Official inventory feed unavailable; using existing fallbacks."); }
    if (official) {
      try { official.data.imageUrl = await resolveYachtPhoto(await photoBucket(), url, official.photos, false); }
      catch { /* Preserve factual specs even when image storage is temporarily unavailable. */ }
      if (!official.data.imageUrl) official.data.flags?.push("Listing photo unavailable; retry or upload the original photo.");
      /* The feed reports a non-Active SalesStatus as a flag but still hands
         back the price, so a sold boat arriving this way would show its last
         figure as an asking price — the same fault the scraped path fixes.
         The flag is the only status the mapper exposes, so read it. */
      const feedSold = (official.data.flags ?? []).some(
        (f) => typeof f === "string" && /^listing status:\s*(?!active\b)/i.test(f),
      );
      applyListingStatus(official.data as Partial<ScrapedYacht>, feedSold);
    }
    const data = official?.data ?? await scrapeYacht(url);
    const response = NextResponse.json(data, {
      headers: {
        // Public, 24h shared cache. The frontend talks to /api/scrape-yacht
        // through fetch (no credentials) so "public" is safe; "s-maxage"
        // controls Cloudflare's edge cache lifetime. x-scraped-at is how a
        // later import tells a fresh hit from one that has to be scraped again.
        "Cache-Control": data.imageUrl ? "public, max-age=300, s-maxage=86400" : "no-store",
        [SCRAPED_AT_HEADER]: new Date().toISOString(),
      },
    });
    if (edgeCache && data.imageUrl) {
      try {
        await edgeCache.put(cacheKey, response.clone());
      } catch {
        // Cache writes are best-effort.
      }
    }
    return response;
  } catch (err) {
    /* An expired or non-listing page is a settled answer: the archive holds
       what we scraped when the listing WAS live, and serving that as a
       current import would present a withdrawn boat as available. A blocked
       or transient failure is different — the listing is still out there,
       so the archived copy is the best we can do. */
    const code: ErrorCode = err instanceof ScrapeError ? err.code : "upstream";
    if (code !== "expired" && code !== "not_listing" && code !== "login_wall") {
      try {
        const captured = await capturedYacht(await photoBucket(), url);
        if (captured) {
          /* The archive predates sold detection, so a record captured while
             the boat was for sale still carries its full asking price. Stamp
             the status it does not have rather than let the compare tool
             award a "(lower)" badge to a figure nobody can act on — we know
             the listing is unreachable, not that it is still available. */
          const replay = captured as Partial<ScrapedYacht>;
          if (replay.listingStatus === undefined) replay.listingStatus = "active";
          return NextResponse.json(replay, { headers: { "Cache-Control": "no-store" } });
        }
      } catch { /* A missing/unavailable archive must not hide the original failure. */ }
    }
    if (!(err instanceof ScrapeError)) {
      console.warn(
        "[scrape-yacht] import failed:",
        err instanceof Error ? err.message : "unknown error",
      );
    }
    /* Friendly text only — a raw exception string ("Failed to construct
       'URL'") is not something to show a buyer. NEVER cache errors; a
       transient Firecrawl blip shouldn't poison the cache for 24h. */
    return errorResponse(code, err instanceof ScrapeError ? err.message : ERROR_MESSAGE[code]);
  }
}
