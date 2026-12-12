/**
 * Why a listing import failed, and what the page actually was.
 *
 * `/api/scrape-yacht` used to answer every failure with the same 502 "this
 * site blocked automatic import" text. That is wrong often enough to matter:
 * a Craigslist post whose author deleted it, a Facebook Marketplace login
 * wall and a Google search page are three different problems with three
 * different things for the visitor to do, and none of them is "the site
 * refused us". The compare tool keys its message off `code`, so the
 * classification lives here next to the markers it is derived from.
 */

/** Machine-readable failure reason shared with the compare-tool client. */
export type ErrorCode =
  | "blocked"
  | "expired"
  | "login_wall"
  | "not_listing"
  | "invalid_url"
  | "rate_limited"
  | "upstream";

/** HTTP status each code answers with. */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  blocked: 502,
  expired: 404,
  login_wall: 422,
  not_listing: 422,
  invalid_url: 400,
  rate_limited: 429,
  upstream: 502,
};

/** Visitor-facing text. Never a raw exception message. */
export const ERROR_MESSAGE: Record<ErrorCode, string> = {
  blocked:
    "This site blocked automatic import. Open the listing and use “Import from listing screenshots” below.",
  expired:
    "That listing is no longer online — it was removed or has expired. Check the link, or import from listing screenshots below.",
  login_wall:
    "That page needs a login before it will show the boat, so it cannot be imported. Open it yourself and use “Import from listing screenshots” below.",
  not_listing:
    "That link is not a single boat listing. Open the vessel's own listing page and paste that URL instead.",
  invalid_url: "Enter an https:// listing URL.",
  rate_limited: "Too many requests from this network — please try again later.",
  upstream:
    "The import could not be completed just now. Try again, or use “Import from listing screenshots” below.",
};

/**
 * A failure with a known cause. Thrown through the scrape pipeline so the
 * route handler can answer with the matching status + code rather than
 * guessing from an exception string.
 */
export class ScrapeError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message = ERROR_MESSAGE[code]) {
    super(message);
    this.name = "ScrapeError";
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/*  Page classification                                                */
/* ------------------------------------------------------------------ */

/**
 * The listing is gone: deleted, expired, or the URL never existed. Distinct
 * from "blocked" — retrying or screenshotting will not help, the boat is not
 * there. Craigslist expires every post, so this is the single most common
 * failure on a pasted link that sat in someone's notes for a month.
 */
const EXPIRED_MARKERS = [
  /this posting has (?:expired|been (?:deleted|flagged|removed))/i,
  /posting (?:has been|was) (?:deleted|removed) by its author/i,
  /this (?:listing|advert|ad) (?:has )?(?:expired|has been removed|is no longer (?:listed|posted))/i,
  /listing (?:not found|no longer exists|has been removed)/i,
  /\b(?:404|410)\s*[-–—:]?\s*(?:not found|gone|page not found)/i,
  /\bpage not found\b/i,
  /\bnot found\b\s*\(\s*404\s*\)/i,
  /we (?:can'?t|cannot|could not) find (?:that|this) page/i,
  /sorry,?\s*(?:this|that) (?:page|listing) (?:doesn'?t|does not) exist/i,
  /the page you (?:requested|are looking for) (?:was not found|does not exist|no longer exists)/i,
];

/**
 * The page withholds the boat behind a sign-in. Facebook Marketplace is the
 * one that reached production: it answers 200 with the title "Log in or sign
 * up to view", which the old pipeline happily imported as the vessel's name.
 */
const LOGIN_WALL_MARKERS = [
  /log ?in or sign ?up to (?:view|continue|see)/i,
  /(?:log|sign) ?in ?to (?:facebook|continue|view|see this)/i,
  /facebook\s*[-–|]\s*(?:log ?in|sign ?up)/i,
  /you must (?:log ?in|sign ?in) to (?:view|continue|see)/i,
  /(?:create an account|sign ?up) to (?:view|continue|see)/i,
  /please (?:log ?in|sign ?in) to (?:view|continue|access)/i,
  /\bmembers? only\b.{0,40}\b(?:log ?in|sign ?in)\b/i,
  /this content is only available to (?:members|registered)/i,
];

/** The site refused the fetch: bot check, captcha, WAF, hard 403. */
const BLOCKED_MARKERS = [
  /access denied/i,
  /just a moment/i,
  /\bcaptcha\b/i,
  /security (?:check|verification)/i,
  /403 forbidden/i,
  /attention required/i,
  /are you a human/i,
  /checking your browser/i,
  /request (?:blocked|unsuccessful)/i,
  /* Narrow on purpose: plenty of real listing pages carry a bare
     "enable JavaScript" <noscript> notice, so only the full interstitial
     phrasing counts as a refusal. */
  /enable javascript (?:and cookies )?to continue/i,
  /robot check/i,
  /security verification/i,
  /cf-browser-verification|px-captcha|_Incapsula_/i,
  /cf-challenge|cf-browser-verification|challenge-platform|px-captcha|_Incapsula_/i,
  /Target URL returned error/i,
];

function anyMatch(markers: RegExp[], text: string): boolean {
  return markers.some((re) => re.test(text));
}

/** True when the text reads as a removed/expired/never-existed page. */
export function expiredListingPage(text: string): boolean {
  return !!text && anyMatch(EXPIRED_MARKERS, text);
}

/** True when the text reads as a login/sign-up wall. */
export function loginWallPage(text: string): boolean {
  return !!text && anyMatch(LOGIN_WALL_MARKERS, text);
}

/** True when the text reads as a bot check / WAF refusal. */
export function blockedPage(text: string): boolean {
  return !!text && anyMatch(BLOCKED_MARKERS, text);
}

/**
 * Most specific reason this page cannot be imported, or null if it looks
 * usable. Order matters: a deleted Craigslist post also renders a generic
 * "not found" that the blocked markers would otherwise claim, and a login
 * wall is a more actionable answer than "blocked".
 *
 * `httpStatus` is the upstream status when we know it (Firecrawl reports it
 * in `data.metadata.statusCode` even on a 200 of its own).
 */
export function classifyPageProblem(
  text: string,
  httpStatus?: number | null,
): ErrorCode | null {
  if (httpStatus === 404 || httpStatus === 410) return "expired";
  if (expiredListingPage(text)) return "expired";
  if (loginWallPage(text)) return "login_wall";
  if (httpStatus === 401 || httpStatus === 403) return "blocked";
  if (blockedPage(text)) return "blocked";
  return null;
}

/* ------------------------------------------------------------------ */
/*  Sold / off-market detection                                        */
/* ------------------------------------------------------------------ */

/**
 * A sold boat's last price is not an asking price.
 *
 * The Denison 2018 Azimut 55S sold in 2019 and still shows $1,190,000 on the
 * page. Imported as an asking price it went onto a comparison card next to
 * live listings, where the tool's "(lower)" badge treats it as a real offer.
 * Markers are deliberately narrow — phrased as a status, not as any mention
 * of the word "sold" — because wrongly marking a live listing sold is just as
 * damaging as the reverse. "Sold over 500 boats" in a brokerage footer must
 * not match.
 */
const SOLD_MARKERS = [
  /\bsale\s+pending\b/i,
  /\bunder\s+contract\b/i,
  /\boff\s*[-\s]?market\b/i,
  /\b(?:status|availability|listing status|price|asking)\s*[:|]\s*sold\b/i,
  /\bthis\s+(?:yacht|boat|vessel|listing)\s+(?:has\s+been\s+|is\s+|was\s+)?sold\b/i,
  /\bsold\s+(?:in\s+)?(?:19|20)\d{2}\b/i,
  /\bsold\s*[|·—–-]\s*(?:19|20)\d{2}\b/i,
  /\bno\s+longer\s+(?:available|for\s+sale|on\s+the\s+market)\b/i,
  /\brecently\s+sold\b/i,
  /^\s*#{0,6}\s*sold\s*$/im,
];

/** True when the page presents the vessel as sold / pending / off market. */
export function soldListingPage(text: string): boolean {
  if (!text) return false;
  return SOLD_MARKERS.some((re) => re.test(text));
}

/* ------------------------------------------------------------------ */
/*  Value hygiene                                                      */
/* ------------------------------------------------------------------ */

/**
 * Stringified non-values that an AI extractor hands back for a field it could
 * not read. Facebook Marketplace came back with location "false" and that
 * rendered verbatim on a comparison card.
 */
const NON_VALUES = /^(?:false|true|null|undefined|nan|none|n\/?a|unknown|not specified|not listed|-+|—+)$/i;

/** The location string, or null when it is a stringified non-value. */
export function cleanLocation(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  // Collapse internal whitespace too: a place name split across a line break
  // in the markup is one location, not a two-line string on a card.
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed || trimmed.length > 80) return null;
  if (NON_VALUES.test(trimmed)) return null;
  // A location needs at least one letter; "0", "." and "," are not places.
  if (!/[a-z]/i.test(trimmed)) return null;
  // Markup leaking through an extractor is not a place: a Facebook login page
  // produced "focus-ring-outline-link:2px auto var(--fo..." as a location.
  if (/[{}<>;=:]|var\(|\d\s*px\b|--[a-z]/i.test(trimmed)) return null;
  return trimmed;
}

/** The year, or null when it is zero / out of range / a stringified non-value. */
export function cleanYear(value: number | null | undefined, maxYear: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < 1900 || value > maxYear) return null;
  return value;
}

/* ------------------------------------------------------------------ */
/*  Generator hours are not engine hours                               */
/* ------------------------------------------------------------------ */

/**
 * Blank out generator-hour figures so the engine-hour extractors cannot read
 * them.
 *
 * On the Denison 55S the only hours on the page were "Generator Hours: 1,052",
 * and the loose `(\d+) hours` fallback imported them as the engine hours — a
 * number a buyer would use to judge the boat's remaining life. A genset runs
 * on its own clock and the two are unrelated.
 *
 * Each masked figure is replaced with same-length filler so byte offsets (and
 * therefore every other extractor working on the same string) stay put.
 */
const GENERATOR_HOURS_RE = new RegExp(
  [
    // "Generator Hours: 1,052", "Gen Hours 900", "Genset ... 1200 hrs"
    /* "Cummins Onan generator 21.5 kW - 1052 hours" (Denison): the kW rating
       sits between the word and the hours, so allow anything on the same
       line as long as the hours keyword follows. Listed first so it wins. */
    String.raw`(?:generator|genset|gen[ \t.]?set)(?:(?!engine)[^\n]){0,60}?\d[\d,]*[ \t]*(?:hours?|hrs?)\b`,
    String.raw`(?:generator|genset|gen[ \t.]?set|\bgen\b)(?:(?!engine)[^0-9\n]){0,24}\d[\d,]*(?:[ \t]*(?:hours?|hrs?)\b)?`,
    /* "450 hours on generator". The hours keyword is REQUIRED and no newline
       may be crossed: without both, "Engine Hours: 1,340\nGenerator Hours:
       1,052" matched "1,340 <newline> Generator" and masked the real engine
       figure, so a page listing both came back with no engine hours at all. */
    String.raw`\d[\d,]*[ \t]*(?:hours?|hrs?)[ \t]*(?:on[ \t]+(?:the[ \t]+)?)?(?:generator|genset)\b`,
  ].join("|"),
  "gi",
);

export function maskGeneratorHours(text: string): string {
  if (!text) return text;
  return text.replace(GENERATOR_HOURS_RE, (match) => "·".repeat(match.length));
}

/**
 * Patterns whose capture is the hours figure, not a nearby rating.
 * "generator 21.5 kW - 1052 hours" must yield 1052, never 21.5.
 */
const GENERATOR_HOUR_VALUE_RES = [
  /* "Cummins Onan generator 21.5 kW - 1052 hours", "genset ... 1200 hrs". */
  /(?:generator|genset|gen[ \t.]?set)(?:(?!engine)[^\n]){0,80}?(\d[\d,]*(?:\.\d+)?)[ \t]*(?:hours?|hrs?)\b/gi,
  /* "Generator Hours: 1,052", "Gen Hours: 900". */
  /(?:generator|genset|gen[ \t.]?set|\bgen\b)[ \t]*hours?[ \t]*[:\-]?[ \t]*(\d[\d,]*(?:\.\d+)?)/gi,
  /* "450 hours on generator". */
  /(\d[\d,]*(?:\.\d+)?)[ \t]*(?:hours?|hrs?)[ \t]*(?:on[ \t]+(?:the[ \t]+)?)?(?:generator|genset|gen[ \t.]?set)\b/gi,
];

const ENGINE_HOUR_VALUE_RES = [
  /(?:engine|propulsion)[ \t]*hours?[ \t]*[:\-]?[ \t]*(\d[\d,]*(?:\.\d+)?)/gi,
  /hours?[ \t]*(?:on[ \t]+(?:the[ \t]+)?)?(?:the[ \t]+)?engines?[ \t]*[:\-]?[ \t]*(\d[\d,]*(?:\.\d+)?)/gi,
  /(\d[\d,]*(?:\.\d+)?)[ \t]*(?:engine|propulsion)[ \t]*hours?\b/gi,
  /(\d[\d,]*(?:\.\d+)?)[ \t]*hours?[ \t]*(?:on[ \t]+(?:the[ \t]+)?)?engines?\b/gi,
];

function hourFigures(text: string, patterns: readonly RegExp[]): number[] {
  const found: number[] = [];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const raw = match[1];
      if (!raw) continue;
      const n = Number(raw.replace(/,/g, ""));
      if (Number.isFinite(n)) found.push(n);
    }
  }
  return found;
}

function sameHourFigure(claimed: number, found: number): boolean {
  return Math.abs(claimed - found) < 0.001;
}

/**
 * Cross-check an engine-hour figure from the Firecrawl v2 JSON extract.
 *
 * The extract is a bare number, so the text mask never sees it. On the
 * Denison 55S the model returned 1052 from "generator 21.5 kW - 1052 hours".
 * Drop the figure when the page gives it only as generator or genset hours.
 * Keep it when the same number is also stated for the engines, or when the
 * page text does not mention it in generator context at all.
 */
export function engineHoursCorroborated(
  hours: number | null | undefined,
  pageText: string,
): number | null {
  if (typeof hours !== "number" || !Number.isFinite(hours) || hours <= 0) return null;
  if (!pageText) return hours;
  const generator = hourFigures(pageText, GENERATOR_HOUR_VALUE_RES);
  if (!generator.some((n) => sameHourFigure(hours, n))) return hours;
  const engine = hourFigures(pageText, ENGINE_HOUR_VALUE_RES);
  return engine.some((n) => sameHourFigure(hours, n)) ? hours : null;
}

/* ------------------------------------------------------------------ */
/*  Feet-and-inches dimensions                                        */
/* ------------------------------------------------------------------ */

/**
 * Parse a labelled feet-and-inches dimension to decimal feet.
 *
 * Brokerage spec tables write beam as `15 ft 5 in`, `15' 5"` or `15’5”`, and
 * the existing single-number patterns either missed it entirely or truncated
 * the inches. Returns null when the label is absent or the figure is outside
 * `min`..`max` feet.
 */
export function parseFeetInches(
  text: string,
  label: RegExp,
  bounds: { min: number; max: number },
): number | null {
  /* The label is inlined into a larger pattern, so any capture group inside
     it would shift the feet/inches group numbers and silently break the
     parse. Neutralise them: `(` becomes `(?:`, which keeps the grouping and
     drops the capture. */
  const labelSource = label.source.replace(/\((?!\?)/g, "(?:");
  const re = new RegExp(
    `(?:${labelSource})[^0-9a-zA-Z\\n]{0,24}` +
      `(\\d{1,3}(?:\\.\\d+)?)\\s*(?:'|’|´|ft\\b|feet\\b|foot\\b)` +
      `(?:\\s*[-–]?\\s*(\\d{1,2}(?:\\.\\d+)?)\\s*(?:"|”|''|in\\b|ins\\b|inch(?:es)?\\b))?`,
    "i",
  );
  const m = re.exec(text);
  if (!m) return null;
  const feet = parseFloat(m[1]);
  if (!Number.isFinite(feet)) return null;
  const inches = m[2] ? parseFloat(m[2]) : 0;
  if (inches >= 12) return null; // not an inches figure
  const total = Math.round((feet + inches / 12) * 10) / 10;
  if (total < bounds.min || total > bounds.max) return null;
  return total;
}

/* ------------------------------------------------------------------ */
/*  Location from a City, State pair                                  */
/* ------------------------------------------------------------------ */

const US_STATES =
  "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC" +
  "|Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming";

const CITY_STATE_RE = new RegExp(
  `\\b([A-Z][a-zA-Z.'’-]+(?:\\s+[A-Z][a-zA-Z.'’-]+){0,2}),\\s*(${US_STATES})\\b`,
);

/**
 * Capitalised words that introduce a location rather than belong to it. The
 * city pattern allows up to three words, so "Lying Seattle, WA" otherwise
 * yields the city "Lying Seattle".
 */
const LOCATION_LEAD_WORDS =
  /^(?:Lying|Located|Location|Berthed|Based|Moored|Docked|Port|Marina|In|At|From|Currently|Now|Boat|Yacht|Vessel|Sale|For)\s+/i;

/**
 * Last-resort location: a well-formed "City, State" pair.
 *
 * The labelled patterns need the page to print "Location:" next to the place.
 * Denison prints `Fort Lauderdale, Florida` in the listing header with no
 * label, so a boat that plainly states where it lies came back with location
 * null. Restricted to a capitalised 1–3 word city followed by a real US state
 * so prose ("...cruised from Seattle, heading north") cannot match.
 */
export function cityStateLocation(text: string): string | null {
  if (!text) return null;
  const m = CITY_STATE_RE.exec(text.slice(0, 6000));
  if (!m) return null;
  let city = m[1];
  // Strip any leading lead-in words ("Lying Seattle" -> "Seattle").
  for (let i = 0; i < 3 && LOCATION_LEAD_WORDS.test(city); i++) {
    city = city.replace(LOCATION_LEAD_WORDS, "");
  }
  if (!city) return null;
  return cleanLocation(`${city}, ${m[2]}`);
}

/* ------------------------------------------------------------------ */
/*  Slug token tidying                                                */
/* ------------------------------------------------------------------ */

/**
 * Collapse adjacent repeated tokens.
 *
 * United Yacht's slug `2024-Viking-54-54-Convertible-NOMAD` names the length
 * twice — once as the series, once as the model — and the slug parser joined
 * both, putting "2024 Viking 54 54 Convertible Nomad" on a card.
 */
export function dedupeAdjacentTokens(tokens: string[]): string[] {
  const out: string[] = [];
  for (const token of tokens) {
    const previous = out[out.length - 1];
    if (previous && previous.toLowerCase() === token.toLowerCase()) continue;
    out.push(token);
  }
  return out;
}

/**
 * Drop a trailing year-and-location tail from a slug-derived model.
 *
 * Denison's `55-Azimut-55s-2018-Fort-Lauderdale-Florida` yielded the model
 * "55s 2018 Fort Lauderdale". Everything from the year onwards is listing
 * metadata the slug happens to carry, not part of the model name, so the
 * model is truncated at the first 4-digit year. Only applied when at least
 * one token precedes the year — a model that is itself a year-like number
 * (rare, but "Bayliner 2352") is left alone.
 */
export function stripTrailingYearTail(tokens: string[], maxYear: number): string[] {
  const yearAt = tokens.findIndex((t) => {
    if (!/^\d{4}$/.test(t)) return false;
    const n = parseInt(t, 10);
    return n >= 1950 && n <= maxYear;
  });
  if (yearAt > 0) return tokens.slice(0, yearAt);
  return tokens;
}
