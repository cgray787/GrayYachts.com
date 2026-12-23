/**
 * Untrusted ad-tag fields posted by the /sell quiz.
 *
 * The page reads these from the landing URL and sessionStorage; the server
 * never trusts that. Empty or invalid values are dropped so a missing tag
 * cannot block a lead. Existing keys (gclid, landing_page) stay on the
 * whitelist so Google Ads and Command Center keep working.
 */

export const ATTRIBUTION_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "utm_id",
  "fbclid",
  "gclid",
  "gbraid",
  "wbraid",
  "ad_id",
  "adset_id",
  "campaign_id",
  "placement",
  "landing_page",
  "landing_url",
  "referrer",
] as const;

export type AttributionKey = (typeof ATTRIBUTION_KEYS)[number];

const MAX_LEN: Record<AttributionKey, number> = {
  utm_source: 200,
  utm_medium: 200,
  utm_campaign: 200,
  utm_content: 200,
  utm_term: 200,
  utm_id: 200,
  fbclid: 500,
  gclid: 500,
  gbraid: 500,
  wbraid: 500,
  ad_id: 200,
  adset_id: 200,
  campaign_id: 200,
  placement: 200,
  landing_page: 2000,
  landing_url: 2000,
  referrer: 2000,
};

const URL_KEYS = new Set<AttributionKey>(["landing_page", "landing_url", "referrer"]);

function asTrimmedString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function stripControls(value: string): string {
  return value.replace(/[\u0000-\u001F\u007F]/g, "");
}

/** Keep a full http(s) URL; drop credentials, other schemes, and junk. */
export function sanitizeLandingUrl(value: unknown, max = 2000): string {
  const raw = stripControls(asTrimmedString(value)).slice(0, max);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    if (url.username || url.password) return "";
    return raw;
  } catch {
    return "";
  }
}

export function sanitizeAttributionValue(key: AttributionKey, value: unknown): string {
  if (URL_KEYS.has(key)) return sanitizeLandingUrl(value, MAX_LEN[key]);
  return stripControls(asTrimmedString(value)).slice(0, MAX_LEN[key]);
}

/**
 * Flat string map stored on valuation_leads.attribution.
 * landing_url is the contract key; landing_page is kept in sync so older
 * readers still see the full landing URL.
 */
export function attributionFromBody(body: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ATTRIBUTION_KEYS) {
    const value = sanitizeAttributionValue(key, body[key]);
    if (value) out[key] = value;
  }
  if (!out.landing_url && out.landing_page) out.landing_url = out.landing_page;
  if (!out.landing_page && out.landing_url) out.landing_page = out.landing_url;
  return out;
}
