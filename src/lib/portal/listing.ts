// How a listing is doing, for its owners. Pure logic. Every figure is one that
// was recorded: a missing one stays missing, never 0 and never estimated.

/** Known sources. Any other key still works; it is named from the key itself. */
const SOURCES: Record<string, { label: string; about: string; color: string; dash?: string; words?: Partial<Record<Metric, string>> }> = {
  boatwizard: { label: "BoatWizard", about: "YachtWorld, Boat Trader and boats.com", color: "#B9822B" },
  yachtway: { label: "YachtWay", about: "Your listing on YachtWay", color: "#a9b8cd", dash: "7 5" },
  meta: { label: "Meta", about: "Facebook and Instagram", color: "#3D8BE0", words: { inquiries: "Messages" } },
  google: { label: "Google", about: "Visits to your page on grayyachts.com from Google", color: "#C2608F", words: { views: "Page visits" } },
};
// Four solid colors cannot all stay apart for color blind readers, so later
// sources share a light line and are told apart by dashes and their name.
const OTHER = { color: "#a9b8cd", dash: "2 5" };

export const METRICS = ["views", "saves", "clicks", "inquiries"] as const;
export type Metric = (typeof METRICS)[number];
const WORDS: Record<Metric, string> = { views: "Views", saves: "Saved by buyers", clicks: "Clicks to your listing", inquiries: "Inquries" };
export const RANGES = [7, 30, 90] as const;
export const LONGEST_RANGE = 90;

export type Figures = Record<Metric, number | null>;

/** Rows of public.portal_listing_status and public.portal_listing_stats (migration 017). */
export const LISTING_STATUS_COLUMNS = "yacht_id, published, listing_slug, asking_price_usd, listed_on, sources, showings, offers, note, note_updated_at";
export const LISTING_STATS_COLUMNS = "yacht_id, source, period_start, period_end, views, saves, clicks, inquiries";
export interface ListingStatusRow {
  yacht_id: string;
  published: boolean;
  listing_slug: string | null;
  asking_price_usd: number | null;
  listed_on: string | null;
  sources: string[] | null;
  /** Null when not recorded. */
  showings: number | null;
  offers: number | null;
  note: string | null;
  note_updated_at: string | null;
}
export interface ListingStatsRow extends Figures {
  yacht_id: string;
  source: string;
  period_start: string;
  period_end: string;
}
export interface Listing {
  status: ListingStatusRow;
  stats: ListingStatsRow[];
  /** Today in Seattle, YYYY-MM-DD. Set on the server so both sides agree. */
  today: string;
}

export function sourceInfo(key: string): { label: string; about: string | null; color: string; dash?: string } {
  const known = Object.hasOwn(SOURCES, key) ? SOURCES[key] : null;
  if (known) return known;
  return { label: key.split("_").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" "), about: null, ...OTHER };
}
export const metricLabel = (source: string, metric: Metric) => (Object.hasOwn(SOURCES, source) && SOURCES[source].words?.[metric]) || WORDS[metric];

/** Plain calendar days, never moved between time zones. */
export function addDays(day: string, n: number): string {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const dayText = (day: string, year = false) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });

const NONE: Figures = { views: null, saves: null, clicks: null, inquiries: null };
const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);

export interface SourceBox {
  key: string;
  label: string;
  about: string | null;
  color: string;
  dash?: string;
  figures: Figures;
  /** daily: covers the chosen range. period: a report for its own dates. none: nothing recorded. */
  basis: "daily" | "period" | "none";
  dates: string | null;
}

export interface ListingView {
  boxes: SourceBox[];
  totals: Record<"views" | "inquiries", { value: number; note: string } | null>;
  days: string[];
  /** Null where a day has no figure. */
  lines: { key: string; label: string; color: string; dash?: string; values: (number | null)[] }[];
}

const isDay = (r: ListingStatsRow) => r.period_start === r.period_end;

export function listingView(listing: Listing, range: number): ListingView {
  const end = listing.today;
  const start = addDays(end, 1 - range);
  const keys = [...new Set(listing.status.sources ?? [])];
  const boxes = keys.map((key): SourceBox => {
    const { label, about, color, dash } = sourceInfo(key);
    const rows = listing.stats.filter((r) => r.source === key);
    const daily = rows.filter((r) => isDay(r) && r.period_start >= start && r.period_end <= end);
    const base = { key, label, about, color, dash };
    if (daily.length > 0) {
      const figures = daily.reduce<Figures>((sum, r) => ({ views: add(sum.views, r.views), saves: add(sum.saves, r.saves), clicks: add(sum.clicks, r.clicks), inquiries: add(sum.inquiries, r.inquiries) }), NONE);
      return { ...base, figures, basis: "daily", dates: null };
    }
    const latest = rows.filter((r) => !isDay(r)).sort((a, b) => b.period_end.localeCompare(a.period_end) || b.period_start.localeCompare(a.period_start))[0];
    if (latest) {
      const { views, saves, clicks, inquiries } = latest;
      // Name the year unless it is all this year, so an old report never looks current.
      const old = [latest.period_start, latest.period_end].some((d) => d.slice(0, 4) !== end.slice(0, 4));
      return { ...base, figures: { views, saves, clicks, inquiries }, basis: "period", dates: `${dayText(latest.period_start, old)} to ${dayText(latest.period_end, old)}` };
    }
    return { ...base, figures: NONE, basis: "none", dates: null };
  });

  // Only figures that cover the same days are ever added together. When they do
  // not, there is no total: one that left a source out would look wrong beside it.
  const total = (metric: "views" | "inquiries") => {
    const having = boxes.filter((b) => b.figures[metric] !== null);
    if (having.length === 0 || having.some((b) => b.dates !== having[0].dates)) return null;
    const from = having.map((b) => b.label).join(", ").replace(/, ([^,]*)$/, " and $1");
    return { value: having.reduce((sum, b) => sum + (b.figures[metric] ?? 0), 0), note: `From ${from}${having[0].dates ? `, ${having[0].dates}` : ""}` };
  };

  const days = Array.from({ length: range }, (_, i) => addDays(start, i));
  const lines = boxes.filter((b) => b.basis === "daily").map((b) => {
    const byDay = new Map(listing.stats.filter((r) => r.source === b.key && isDay(r)).map((r) => [r.period_start, r.views]));
    return { key: b.key, label: b.label, color: b.color, dash: b.dash, values: days.map((d) => byDay.get(d) ?? null) };
  }).filter((l) => l.values.filter((v) => v !== null).length > 1);
  return { boxes, totals: { views: total("views"), inquiries: total("inquiries") }, days, lines };
}

/** Whether changing the range changes anything. */
export const hasDaily = (listing: Listing) => listing.stats.some((r) => isDay(r) && (listing.status.sources ?? []).includes(r.source));
