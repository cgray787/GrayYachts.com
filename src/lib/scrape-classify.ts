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
  rate_limited: "You've hit the limit of 10 imports an hour. Try again later.",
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

/** Labels a brokerage spec table uses for beam. Shared by HTML and markdown. */
export const BEAM_LABEL = /beam\s*overall|overall\s*beam|max(?:imum)?\s*beam|beam|width/;

/**
 * Parse a labelled feet-and-inches dimension to decimal feet.
 *
 * Brokerage spec tables write beam as `15 ft 5 in`, `15' 5"` or `15’5”`, and
 * the existing single-number patterns either missed it entirely or truncated
 * the inches. boats.com puts the label and the figure in adjacent cells, which
 * become a newline (`Beam\n11 ft 9 in`) or a broken markdown row
 * (`| Beam |\n| 11 ft 9 in |`). The gap may cross that break. A first match
 * that is not a real dimension (40 inches, 2 ft) is skipped so it cannot hide
 * the spec row further down the page.
 *
 * The returned feet keep inch precision (`11 + 9/12`), so the card can render
 * `11' 9"` again. Rounding to one decimal turned 11' 9" into 11.8 ft.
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
    `(?:${labelSource})[^0-9a-zA-Z]{0,80}` +
      `(\\d{1,3}(?:\\.\\d+)?)\\s*(?:'|’|´|ft\\b|feet\\b|foot\\b)` +
      `(?:\\s*[-–]?\\s*(\\d{1,2}(?:\\.\\d+)?)\\s*(?:"|”|''|in\\b|ins\\b|inch(?:es)?\\b))?`,
    "gi",
  );
  for (const m of text.matchAll(re)) {
    const feet = parseFloat(m[1]);
    if (!Number.isFinite(feet)) continue;
    const inches = m[2] ? parseFloat(m[2]) : 0;
    if (!Number.isFinite(inches) || inches >= 12) continue;
    const total = Math.round((feet + inches / 12) * 12) / 12;
    if (total < bounds.min || total > bounds.max) continue;
    return total;
  }
  return null;
}

/** `15' 5"` when the figure has inches, `15 ft` when it does not. */
export function formatFeetInches(ft: number): string {
  if (!Number.isFinite(ft) || ft <= 0) return "N/A";
  const totalInches = Math.round(ft * 12);
  const feet = Math.floor(totalInches / 12);
  const inches = totalInches % 12;
  return inches === 0 ? `${feet} ft` : `${feet}' ${inches}"`;
}

/**
 * Beam stated on the page, in feet. Feet-and-inches win. A metres row is
 * accepted when that is all the page printed.
 */
export function pageBeamFeet(text: string): number | null {
  const fi = parseFeetInches(text, BEAM_LABEL, { min: 3, max: 80 });
  if (fi) return fi;
  const m = text.match(
    /(?:beam\s*overall|overall\s*beam|max(?:imum)?\s*beam|beam|width)\s*(?:\||:|-)?\s*(\d+(?:\.\d+)?)\s*m(?:eter|etre)?s?\b/i,
  );
  if (!m) return null;
  const meters = parseFloat(m[1]);
  if (!Number.isFinite(meters) || meters <= 1 || meters >= 25) return null;
  return Math.round(meters * 3.28084 * 12) / 12;
}

/* ------------------------------------------------------------------ */
/*  Page evidence: year, engine, and specs the page actually states   */
/* ------------------------------------------------------------------ */

/**
 * A copyright notice and the year (or range) it carries: "© 2026",
 * "Copyright © 2005-2026", "© Boats Group 2026". The gap between the mark and
 * the year stays on one line and stops at a title separator, so the boat in
 * "© boats.com | 2024 Viking 54" keeps its year.
 */
const COPYRIGHT_YEARS_RE =
  /(?:©|\bcopyright\b)(?:(?!\s[-–—]\s)[^\d\n|•·]){0,40}\b((?:19|20)\d{2})\b(?:\s*[-–—]\s*((?:19|20)\d{2})\b)?/gi;

/** Drop copyright years. "© 2026 - 2024 Viking" is not a range: keep the 2024. */
function withoutCopyrightYears(text: string): string {
  return text.replace(COPYRIGHT_YEARS_RE, (_notice, first: string, last?: string) =>
    last && Number(last) < Number(first) ? ` ${last}` : " ",
  );
}

/**
 * First model year in a title. A historical year beats a trailing copyright.
 * Copyright years are removed by where they sit, not by comparing them with
 * today: a site still showing "© 2026" in January 2027 is not selling a 2026.
 */
export function yearFromTitle(title: string | null | undefined, maxYear: number): number | null {
  if (!title) return null;
  const years = [...withoutCopyrightYears(title).matchAll(/\b(19[5-9]\d|20[0-4]\d)\b/g)].map((m) => parseInt(m[1], 10));
  const current = new Date().getFullYear();
  const historical = years.filter((y) => y < current && y <= maxYear && y >= 1900);
  const pick = historical[0] ?? years.find((y) => y >= 1900 && y <= maxYear);
  // A current year elsewhere on a page with a copyright notice may still be site
  // furniture, so it is not trusted. "2026 Riva" with no notice is.
  if (pick != null && pick >= current && historical.length === 0 && /©|copyright/i.test(title)) return null;
  return pick ?? null;
}

/**
 * The labelled Year / Year Built / Model Year cell.
 * `| Year | 2000 |` and `Year: 2000` both count. A bare "2000" in the title
 * does not — that is `yearFromTitle`.
 */
export function labelledYear(text: string, maxYear: number): number | null {
  const m = text.match(
    /(?:^|[\n|])\s*(?:year\s*built|year\s*of\s*manufacture|model\s*year|year)\s*(?:\||:|-)?\s*(19[5-9]\d|20[0-4]\d)\b/i,
  );
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n >= 1900 && n <= maxYear ? n : null;
}

/**
 * True when `n` appears as amps (160-amp, 160 amp, 160A) and the page never
 * states that same number as horsepower.
 */
export function numberIsOnlyAmps(text: string, n: number): boolean {
  if (!Number.isFinite(n)) return false;
  const amp = new RegExp(
    `\\b${n}\\s*[-–]?\\s*(?:amps?|amperes?)\\b|\\b${n}\\s*[-–]?\\s*A\\b`,
    "i",
  );
  const hp = new RegExp(`\\b${n}\\s*[-–]?\\s*(?:hp|bhp|horsepower)\\b`, "i");
  return amp.test(text) && !hp.test(text);
}

export interface StructuredEngine {
  make: string | null;
  model: string | null;
  horsepower: number | null;
}

function specCell(text: string, label: string): string | null {
  const re = new RegExp(
    `(?:^|[\\n|])\\s*(?:${label})\\s*(?:\\||:|-|\\s)\\s*([^\\n|]{1,48})`,
    "i",
  );
  const m = re.exec(text);
  if (!m) return null;
  const value = m[1].replace(/\*+/g, "").replace(/\s+/g, " ").trim();
  if (!value || value.length > 40) return null;
  if (/^(?:n\/a|na|none|unknown|-+|—+)$/i.test(value)) return null;
  return value;
}

/** A row whose label is exactly "Power", not "power steering" or "Total Power". */
function powerRow(text: string): string | null {
  const m = text.match(/(?:^|[\n|])\s*power\s*(?:\||:)\s*([^\n|]{1,48})/i);
  if (!m) return null;
  const value = m[1].replace(/\*+/g, "").replace(/\s+/g, " ").trim();
  return value || null;
}

function horsepowerCell(cell: string): number | null {
  if (/\b(?:amps?|amperes?)\b/i.test(cell) && !/\b(?:hp|bhp|horsepower)\b/i.test(cell)) return null;
  const m = cell.match(/(\d{2,5})/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (n < 5 || n > 20000) return null;
  if (numberIsOnlyAmps(cell, n)) return null;
  return n;
}

/**
 * Make, model, and horsepower from a boats.com / YachtWorld spec table.
 * Free-text "160hp" copied off a "160-amp" alternator never qualifies.
 */
export function parseStructuredEngine(text: string): StructuredEngine {
  const make = specCell(text, "engine\\s*make|engine\\s*manufacturer|engine\\s*brand");
  const model = specCell(text, "engine\\s*model(?!\\s*year)");
  const hpCell =
    specCell(text, "total\\s*power") ??
    specCell(text, "total\\s*hp") ??
    specCell(text, "engine\\s*horsepower") ??
    specCell(text, "horse\\s*power") ??
    specCell(text, "horsepower") ??
    specCell(text, "engine\\s*power") ??
    powerRow(text);
  return {
    make: make && /[A-Za-z]/.test(make) ? make : null,
    model: model && /[A-Za-z0-9]/.test(model) && !/^(?:year|hours?)$/i.test(model) ? model : null,
    horsepower: hpCell ? horsepowerCell(hpCell) : null,
  };
}

export function formatStructuredEngine(engine: StructuredEngine): string | null {
  if (!engine.make && !engine.model && engine.horsepower == null) return null;
  const parts = [engine.make, engine.model, engine.horsepower != null ? `${engine.horsepower} hp` : null]
    .filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(" ") : null;
}

/** Longer names first so "Volvo Penta" wins over a shorter prefix. */
const ENGINE_MAKES = [
  "Volvo Penta", "John Deere", "Caterpillar", "Cummins", "Yanmar", "Universal",
  "Lugger", "Mercury", "MerCruiser", "Yamaha", "Honda", "Suzuki", "Detroit",
  "Scania", "Perkins", "Westerbeke", "Nanni", "Vetus", "MAN", "MTU",
];

const ENGINE_COUNT_WORD: Record<string, number> = { single: 1, twin: 2, triple: 3, quad: 4 };

function distinctHorsepower(text: string): number[] {
  const found = new Set<number>();
  const re = /\b(\d{1,3}(?:,\d{3})*|\d{2,5})\s*(?:hp|bhp|horsepower)\b/gi;
  for (const match of text.matchAll(re)) {
    const n = parseInt(match[1].replace(/,/g, ""), 10);
    if (n >= 5 && n <= 20000 && !numberIsOnlyAmps(text, n)) found.add(n);
  }
  return [...found];
}

function cleanEngineModel(model: string, horsepower: readonly number[]): string {
  const makes = new Set(ENGINE_MAKES.map((make) => make.toLowerCase()));
  const stop = /^(?:diesel|diesels|gas|gasoline|inboard|outboard|engine|engines|hp|bhp|horsepower|each|total|power|main|wing|auxiliary|kicker|generator|genset)$/i;
  const parts = model.split(/\s+/).filter(Boolean);
  while (
    parts.length > 1 &&
    (stop.test(parts[parts.length - 1]) ||
      makes.has(parts[parts.length - 1].toLowerCase()) ||
      /^\d+hp$/i.test(parts[parts.length - 1]))
  ) {
    parts.pop();
  }
  while (
    parts.length > 1 &&
    /^\d[\d,]*$/.test(parts[parts.length - 1]) &&
    horsepower.includes(parseInt(parts[parts.length - 1].replace(/,/g, ""), 10))
  ) {
    parts.pop();
  }
  return parts.join(" ");
}

/** "3 engines total", or null when the page doesn't give a count. */
function statedEngineCount(text: string): number | null {
  const match = text.match(/\b(\d+)\s+engines?\s+total\b/i);
  if (!match) return null;
  const n = parseInt(match[1], 10);
  return n >= 1 && n <= 8 ? n : null;
}

/**
 * The propulsion engine, not the wing, get-home, or generator sitting next
 * to it. "Lugger 668D main engine" outranks "Yanmar 3GM 30hp wing engine".
 */
function engineDuty(around: string): number {
  if (/\b(?:wing|auxiliary|kicker|get-?home)\b/i.test(around)) return -80;
  if (/\b(?:generator|genset)\b/i.test(around)) return -80;
  if (/\bmain\b/i.test(around)) return 80;
  return 0;
}

function enginePhrase(text: string): { count: number | null; make: string; model: string; index: number; raw: string } | null {
  const makes = [...ENGINE_MAKES].sort((a, b) => b.length - a.length).map((make) => make.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(
    `(?:(\\d+)[ \\t]*[x×][ \\t]*|\\b(triple|twin|quad|single)[ \\t]+)?\\b(${makes.join("|")})[ \\t]+([A-Za-z0-9][A-Za-z0-9./+-]*(?:[ \\t]+[A-Za-z0-9][A-Za-z0-9./+-]*){0,2})`,
    "gi",
  );
  const horsepower = distinctHorsepower(text);
  let best: { count: number | null; make: string; model: string; index: number; raw: string; score: number } | null = null;
  for (const match of text.matchAll(re)) {
    const model = cleanEngineModel(match[4], horsepower);
    if (!/\d/.test(model)) continue;
    const count = match[1]
      ? parseInt(match[1], 10)
      : match[2]
        ? ENGINE_COUNT_WORD[match[2].toLowerCase()] ?? null
        : null;
    const raw = match[0];
    const index = match.index ?? 0;
    /* Stay on this line. The next bullet is often the wing engine, and a
       window that crosses it would punish the main engine for its neighbour. */
    const lineEnd = text.indexOf("\n", index);
    const around = text.slice(index, lineEnd === -1 ? text.length : lineEnd);
    const score = (count != null && count > 1 ? 2 : 0) + model.length + engineDuty(around);
    if (!best || score > best.score) best = { count, make: match[3], model, index, raw, score };
  }
  return best ? { count: best.count, make: best.make, model: best.model, index: best.index, raw: best.raw } : null;
}

/**
 * The one horsepower figure on the page, unless it belongs to the wing,
 * thruster, or generator rather than the engine we picked.
 */
function horsepowerForPhrase(text: string, phraseAt: number, phraseRaw: string): number | null {
  const all = distinctHorsepower(text);
  if (all.length !== 1) return null;
  const n = all[0];
  const hpAt = text.search(new RegExp(`\\b${n}\\s*(?:hp|bhp|horsepower)\\b`, "i"));
  if (hpAt < 0) return null;
  const around = text.slice(Math.max(0, hpAt - 60), hpAt + 24);
  const onThisEngine = hpAt >= phraseAt - 8 && hpAt <= phraseAt + phraseRaw.length + 80;
  if (!onThisEngine && /\b(?:wing|auxiliary|kicker|generator|genset|thruster|outboard)\b/i.test(around)) return null;
  return n;
}

function formatEngineLine(count: number | null, make: string, model: string, horsepower: number | null): string {
  const head = count != null && count > 1 ? `${count}x ${make} ${model}` : `${make} ${model}`;
  return (horsepower != null ? `${head} ${horsepower} hp` : head).replace(/\s+/g, " ").trim();
}

/**
 * Make, model, count, and horsepower printed on the listing.
 * A spec-table make/model wins. A lone horsepower cell does not, so
 * "Total power 1779 hp" cannot hide "Triple Cummins QSC 8.3".
 * Several different hp figures (each vs combined) are left off the string.
 */
export function engineFromListing(text: string): string | null {
  if (!text) return null;
  const structured = parseStructuredEngine(text);
  if (structured.make || structured.model) return formatStructuredEngine(structured);
  const phrase = enginePhrase(text);
  if (!phrase) return null;
  const count = statedEngineCount(text) ?? phrase.count;
  return formatEngineLine(
    phrase.make ? count : null,
    phrase.make,
    phrase.model,
    horsepowerForPhrase(text, phrase.index, phrase.raw),
  );
}

/**
 * Hours on the main propulsion engine as written in a description,
 * e.g. "Lugger 668D main engine (8953 hrs.)".
 * A wing-engine clock and a generator clock do not count, and neither does
 * "replaced approx. 30 hrs ago".
 */
export function mainEngineHours(text: string): number | null {
  if (!text) return null;
  const masked = maskGeneratorHours(text);
  const match = masked.match(/\bmain\s+engine\b[^\n]{0,40}?\(\s*(\d[\d,]*)\s*hrs?\.?\s*\)/i);
  if (!match) return null;
  const n = parseInt(match[1].replace(/,/g, ""), 10);
  return n >= 1 && n <= 50000 ? n : null;
}

/**
 * True when the captured page actually rendered a spec block (Boat Details,
 * Measurements, a spec table). A prose mention of "the specifications below"
 * is not one — boats.com sometimes returns the gallery and the description
 * with that block missing entirely.
 */
export function pageHasSpecSection(text: string): boolean {
  if (!text) return false;
  if (/spec-table|name=["']bdp-specs["']|id=["'](?:boat-details|measurements|propulsion)["']/i.test(text)) return true;
  if (/\bboat\s+details\b/i.test(text) && /\b(?:length|beam|loa|engine\s+make)\b/i.test(text)) return true;
  return /(?:^|[\n|])\s*(?:length(?:\s*overall)?|overall\s*length|l\.?o\.?a\.?|beam|engine\s+make)\s*(?:\||:)\s*\d/i.test(text);
}

/**
 * Length to keep when the page never rendered a spec table.
 * A figure the page prints as feet is a fact. Otherwise keep the extract
 * when it agrees with the model number (Nordhavn 46 → 46), else the model
 * number, else the extract — and mark it approximate. Never drop it to null
 * just because no spec row exists.
 */
export function lengthWhenPageHasNoSpecTable(input: {
  hasSpecTable: boolean;
  statedFt: number | null;
  extractedFt: number | null;
  modelFt: number | null;
}): { lengthFt: number | null; approximate: boolean } {
  if (input.hasSpecTable || input.statedFt != null) return { lengthFt: null, approximate: false };
  const { extractedFt, modelFt } = input;
  if (extractedFt != null && modelFt != null && Math.abs(extractedFt - modelFt) <= 1.05) {
    return { lengthFt: extractedFt, approximate: true };
  }
  if (modelFt != null) return { lengthFt: modelFt, approximate: true };
  if (extractedFt != null) return { lengthFt: extractedFt, approximate: true };
  return { lengthFt: null, approximate: false };
}

/**
 * An unstated beam is shown only when it agrees with the extract (within
 * half a foot) and the caller lists it as approximate. A profile beam the
 * extract does not support, or an extract beam nothing else supports, stays
 * off the card so a fabricated width is never a fact.
 */
export function approximateBeamFt(
  statedFt: number | null,
  extractedFt: number | null,
  otherFt: number | null,
): number | null {
  if (statedFt != null || extractedFt == null || otherFt == null) return null;
  if (Math.abs(extractedFt - otherFt) > 0.5) return null;
  return extractedFt;
}

/** Drop an hp figure whose only support on the page is an amp reading. */
export function stripAmpHorsepower(engine: string | null, pageText: string): string | null {
  if (!engine) return null;
  const stripped = engine
    .replace(/(\d{2,4})\s*(?:hp|bhp|horsepower)\b/gi, (full, digits: string) =>
      numberIsOnlyAmps(pageText, parseInt(digits, 10)) ? "" : full,
    )
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,;])/g, "$1")
    .trim();
  return stripped.length > 2 ? stripped : null;
}

function commaNumber(n: number): string {
  const rounded = Math.round(n);
  const digits = String(Math.abs(rounded));
  if (Math.abs(n - rounded) > 0.05) return String(n).replace(".", "\\.");
  if (digits.length <= 3) return digits;
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",?");
}

function speedOnPage(text: string, speed: number): boolean {
  const n = commaNumber(speed);
  /* Cruising speed is not maximum speed. A Nordhavn listed at 8.75 kn
     cruise was coming back with that figure in the max-speed cell. */
  const maxLabeled = new RegExp(
    `(?:max(?:imum)?|top)\\s*speed\\s*(?:\\||:|-)?\\s*${n}\\b|\\b${n}\\s*(?:knots?|kn|kts)\\b\\s*(?:max(?:imum)?|top)\\b`,
    "i",
  );
  if (maxLabeled.test(text)) return true;
  const withoutCruise = text.replace(
    /cruis(?:e|ing)\s*speed\s*(?:\||:|-)?\s*\d+(?:\.\d+)?(?:\s*(?:knots?|kn|kts))?/gi,
    " ",
  );
  return new RegExp(`\\b${n}\\s*(?:knots?|kn|kts)\\b`, "i").test(withoutCruise);
}

function rangeOnPage(text: string, range: number): boolean {
  const n = commaNumber(range);
  return new RegExp(
    `\\b${n}\\s*(?:nm|nmi|nautical)\\b|(?:cruising\\s*)?range\\s*(?:\\||:|-)?\\s*${n}\\b`,
    "i",
  ).test(text);
}

function countOnPage(text: string, n: number, label: string): boolean {
  const num = String(Math.round(n));
  return new RegExp(
    `\\b${num}\\s*(?:${label})\\b|(?:${label})\\s*(?:\\||:|-)?\\s*${num}\\b`,
    "i",
  ).test(text);
}

/** Guests, including the "Sleeps N" line brokerage pages use instead of "N guests". */
export function guestsOnPage(text: string, guests: number): boolean {
  const num = String(Math.round(guests));
  if (countOnPage(text, guests, "guests?|passengers?")) return true;
  return new RegExp(
    `\\bsleeps\\s*(?:up\\s*to\\s*)?(?:\\||:|-)?\\s*${num}\\b|\\bsleeping\\s*(?:capacity\\s*)?(?:\\||:|-)?\\s*${num}\\b|\\baccommodates\\s*(?:up\\s*to\\s*)?(?:\\||:|-)?\\s*${num}\\b`,
    "i",
  ).test(text);
}

function engineHoursOnPage(text: string, hours: number): boolean {
  if (engineHoursCorroborated(hours, text) == null) return false;
  const n = commaNumber(hours);
  return new RegExp(
    [
      `engine\\s*hours?[^\\n]{0,40}${n}\\b`,
      `engine\\s*usage\\s*\\(\\s*hours?\\s*\\)[^\\n]{0,24}${n}\\b`,
      `\\b${n}\\b[^\\n]{0,24}engine\\s*hours?`,
      `hours?\\s*(?:on\\s*(?:the\\s*)?engines?)[^\\n]{0,24}${n}\\b`,
      `\\b${n}\\b[^\\n]{0,20}hours?\\s*(?:on\\s*(?:the\\s*)?engines?)`,
      `\\b${n}\\s*(?:engine\\s*)?(?:hours?|hrs?)\\b`,
      `main\\s+engine[^\\n]{0,48}\\(\\s*${n}\\s*hrs?\\.?\\s*\\)`,
      `\\(\\s*${n}\\s*hrs?\\.?\\s*\\)`,
    ].join("|"),
    "i",
  ).test(text);
}

const CABIN_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

/** Cabin count printed as a spec row or as "three-stateroom". A bilge "1 Cabin" is not a stateroom count. */
export function cabinCountFromText(text: string): number | null {
  if (!text) return null;
  const inRange = (raw: string) => {
    const n = parseInt(raw, 10);
    return n >= 1 && n <= 20 ? n : null;
  };
  const labeled = text.match(/\b(?:guest\s+)?cabins?\s*(?:\||:)\s*(\d{1,2})\b/i)
    ?? text.match(/\bstaterooms?\s*(?:\||:)\s*(\d{1,2})\b/i);
  if (labeled) {
    const n = inRange(labeled[1]);
    if (n != null) return n;
  }
  for (const [word, n] of Object.entries(CABIN_WORDS)) {
    if (new RegExp(`\\b${word}[\\s-]staterooms?\\b|\\b${word}[\\s-]cabins?\\b`, "i").test(text)) return n;
  }
  const compound = text.match(/\b(\d{1,2})[\s-]staterooms?\b/i);
  if (compound) {
    const n = inRange(compound[1]);
    if (n != null) return n;
  }
  /* Plural "3 cabins", not the singular "1 Cabin" in an equipment list. */
  const phrase = text.match(/\b(\d{1,2})\s+cabins\b/i);
  if (phrase) {
    const n = inRange(phrase[1]);
    if (n != null) return n;
  }
  return null;
}

function cabinsStated(text: string, cabins: number): boolean {
  if (countOnPage(text, cabins, "cabins?|staterooms?")) return true;
  return cabinCountFromText(text) === Math.round(cabins);
}

function engineOnPage(engine: string, text: string): boolean {
  const hp = [...engine.matchAll(/(\d{2,5})\s*(?:hp|bhp|horsepower)\b/gi)].map((m) => parseInt(m[1], 10));
  for (const n of hp) {
    if (numberIsOnlyAmps(text, n)) return false;
    if (!new RegExp(`\\b${n}\\s*(?:hp|bhp|horsepower)\\b`, "i").test(text)) return false;
  }
  const words = engine.match(/[A-Za-z][A-Za-z0-9/+-]{2,}/g) ?? [];
  const skip = /^(?:hp|bhp|the|and|with|twin|single|diesel|engine|engines|inboard|outboard)$/i;
  const significant = words.filter((word) => !skip.test(word));
  if (significant.length === 0) return hp.length > 0;
  return significant.some((word) => new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text));
}

const FEET_PER_METER = 3.280839895;
/** ±1 ft, wide enough that 59 ft also matches 18.29 m (60.0 ft). */
const LENGTH_TOLERANCE_FT = 1.05;
const BEAM_TOLERANCE_FT = 0.5;

interface PageDimension {
  feet: number;
}

/** Feet, feet-and-inches, and metres printed in the page text. */
function pageDimensions(text: string): PageDimension[] {
  const found: PageDimension[] = [];
  const feet = /(\d{1,3}(?:\.\d+)?)\s*(?:'|’|´|ft\b|feet\b|foot\b)(?:\s*[-–]?\s*(\d{1,2}(?:\.\d+)?)\s*(?:"|”|''|in\b|ins\b|inch(?:es)?\b))?/gi;
  for (const match of text.matchAll(feet)) {
    const whole = parseFloat(match[1]);
    const inches = match[2] ? parseFloat(match[2]) : 0;
    if (!Number.isFinite(whole) || !Number.isFinite(inches) || inches >= 12) continue;
    found.push({ feet: whole + inches / 12 });
  }
  const meters = /(\d{1,3}(?:\.\d+)?)\s*m(?:eter|etre)?s?\b/gi;
  for (const match of text.matchAll(meters)) {
    const m = parseFloat(match[1]);
    if (Number.isFinite(m) && m > 1 && m < 200) found.push({ feet: m * FEET_PER_METER });
  }
  return found;
}

function near(feet: number, target: number, tolerance: number): boolean {
  return Math.abs(feet - target) <= tolerance;
}

/**
 * Whether the page text states this extracted value.
 * Tolerates 59 ft / 59' / 18.29 m, 15' 5" / 15 ft 5 in, "3 x Cummins",
 * 8,953 hours, and decimals such as 34.5.
 */
export function valueStatedOnPage(field: StatedField, value: number | string, pageText: string): boolean {
  if (!pageText || value == null || value === "") return false;
  const text = pageText;
  switch (field) {
    case "year": {
      const year = typeof value === "number" ? value : parseInt(String(value), 10);
      return Number.isFinite(year) && new RegExp(`\\b${year}\\b`).test(text);
    }
    case "lengthFt": {
      const ft = typeof value === "number" ? value : parseFloat(String(value));
      return Number.isFinite(ft) && pageDimensions(text).some((d) => near(d.feet, ft, LENGTH_TOLERANCE_FT));
    }
    case "beamFt": {
      const ft = typeof value === "number" ? value : parseFloat(String(value));
      if (!Number.isFinite(ft)) return false;
      const labeled = pageBeamFeet(text);
      if (labeled != null && near(labeled, ft, BEAM_TOLERANCE_FT)) return true;
      return pageDimensions(text).some((d) => near(d.feet, ft, 0.05));
    }
    case "maxSpeed":
      return typeof value === "number" && speedOnPage(text, value);
    case "range":
      return typeof value === "number" && rangeOnPage(text, value);
    case "cabins":
      return typeof value === "number" && cabinsStated(text, value);
    case "guests":
      return typeof value === "number" && guestsOnPage(text, value);
    case "engineHours":
      return typeof value === "number" && engineHoursOnPage(text, value);
    case "engine":
      return typeof value === "string" && engineStated(value, text);
    default:
      return false;
  }
}

function engineStated(engine: string, text: string): boolean {
  const count = engine.match(/^(\d+)\s*[x×]\s+/i);
  if (count) {
    const n = parseInt(count[1], 10);
    const word = ["", "single", "twin", "triple", "quad"][n] ?? "";
    const countOnPage = new RegExp(
      `\\b${n}\\s*[x×]\\s+|\\b${n}\\s+engines?\\b${word ? `|\\b${word}\\b` : ""}`,
      "i",
    );
    if (!countOnPage.test(text)) return false;
  }
  const horsepower = [...engine.matchAll(/(\d{2,5})\s*(?:hp|bhp|horsepower)\b/gi)].map((m) => parseInt(m[1], 10));
  for (const n of horsepower) {
    if (numberIsOnlyAmps(text, n)) return false;
    if (!new RegExp(`\\b${n}\\s*(?:hp|bhp|horsepower)\\b`, "i").test(text)) return false;
  }
  const body = engine.replace(/^\d+\s*[x×]\s+/i, "");
  const tokens = body.match(/[A-Za-z0-9][A-Za-z0-9./+-]*/g) ?? [];
  const skip = /^(?:hp|bhp|x|the|and|with|twin|single|triple|quad|diesel|diesels|engine|engines|inboard|outboard)$/i;
  const significant = tokens.filter((token) => !skip.test(token) && (token.length >= 3 || /\d/.test(token)));
  if (significant.length === 0) return horsepower.length > 0;
  return significant.every((token) => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(escaped, "i").test(text);
  });
}

export type StatedField =
  | "year"
  | "lengthFt"
  | "beamFt"
  | "maxSpeed"
  | "cabins"
  | "guests"
  | "range"
  | "engine"
  | "engineHours";

export interface PageSpecRecord {
  maxSpeed: number | null;
  range: number | null;
  cabins: number | null;
  guests: number | null;
  beamFt: number | null;
  beamM: number | null;
  engineHours: number | null;
  engine: string | null;
  estimatedFields?: string[];
}

/**
 * Numeric specs the page text does not state become null (the card shows N/A).
 * A beam the page states as feet-and-inches replaces a rounded model figure.
 * Guests survive when the page says "Sleeps N".
 */
export function nullUnsupportedPageSpecs<T extends PageSpecRecord>(record: T, pageText: string): T {
  const out: T = { ...record };
  const drop = new Set<string>();
  const text = pageText ?? "";

  const beam = pageBeamFeet(text);
  if (beam != null) {
    out.beamFt = beam;
    out.beamM = Math.round(beam * 0.3048 * 10) / 10;
    drop.add("beam");
  } else if (out.beamFt != null) {
    out.beamFt = null;
    out.beamM = null;
    drop.add("beam");
  }

  if (out.maxSpeed != null && !speedOnPage(text, out.maxSpeed)) {
    out.maxSpeed = null;
    drop.add("maxSpeed");
  }
  if (out.range != null && !rangeOnPage(text, out.range)) {
    out.range = null;
    drop.add("range");
  }
  if (out.cabins != null && !cabinsStated(text, out.cabins)) {
    out.cabins = null;
    drop.add("cabins");
  }
  if (out.guests != null && !guestsOnPage(text, out.guests)) {
    out.guests = null;
    drop.add("guests");
  }
  if (out.engineHours != null && !engineHoursOnPage(text, out.engineHours)) {
    out.engineHours = null;
  }
  if (out.engine && !engineOnPage(out.engine, text)) {
    out.engine = null;
    drop.add("engine");
  }

  if (out.estimatedFields?.length) {
    const next = out.estimatedFields.filter((key) => !drop.has(key));
    out.estimatedFields = next.length ? next : undefined;
  }
  return out;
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
