// The seller's monthly Marketing page. Pure logic. Every figure is one that was
// recorded: a missing one stays missing, never 0 and never estimated.

/** The only sources there are, in the order shown. Migration 018 holds the same keys, and a test compares them. */
export const MARKETING_SOURCES = [
  { key: "boatwizard", label: "BoatWizard", subtitle: "(YachtWorld, Boat Trader, boats.com)" },
  { key: "yachtway", label: "YachtWay", subtitle: null },
  { key: "fb_marketplace", label: "Facebook Marketplace", subtitle: null },
  { key: "fb_ig_organic", label: "Facebook and Instagram posts", subtitle: null },
  { key: "meta_ads", label: "Facebook and Instagram ads", subtitle: null },
  { key: "google_ads", label: "Google ads", subtitle: null },
  { key: "grayyachts_site", label: "grayyachts.com", subtitle: null },
] as const;
export type MarketingSource = (typeof MARKETING_SOURCES)[number]["key"];

/** Connor's spelling for all authored copy (see CLAUDE.md). Do not correct it. */
export const INQUIRIES_LABEL = "Inquries";

// Rows of migration 018. The per-source showings column is left out on purpose:
// showings are counted once per boat, from the dated log. Clients cannot read the
// log itself, only the count per month in portal_marketing_monthly_showing_counts.
export const MARKETING_METRICS_COLUMNS = "month, source, views, saves, inquiries, updated_at";
export const MARKETING_SHOWINGS_COLUMNS = "month, showings_checked, asking_price_usd, price_change_note, updated_at";
export const MARKETING_SHOWING_COUNTS_COLUMNS = "month, showings";
export const MARKETING_NOTES_COLUMNS = "month, note, status";

export interface MarketingMetricsRow {
  /** First day of the month, YYYY-MM-01. */
  month: string;
  source: string;
  views: number | null;
  saves: number | null;
  inquiries: number | null;
  updated_at: string;
}
export interface MarketingShowingsRow {
  month: string;
  /** Staff looked at this month's showings. With no dated showing, that means 0. */
  showings_checked: boolean;
  asking_price_usd: number | null;
  price_change_note: string | null;
  updated_at: string;
}
/** A month's dated showings, counted. A month without any has no row. */
export interface MarketingShowingCountRow {
  month: string;
  showings: number;
}
export interface MarketingNoteRow {
  month: string;
  note: string;
  status: string;
}
export interface MarketingRows {
  metrics: MarketingMetricsRow[];
  showings: MarketingShowingsRow[];
  showingCounts: MarketingShowingCountRow[];
  notes: MarketingNoteRow[];
}

export const CLIENT_NOTE_STATUSES = ["approved", "published"] as const;

/** Notes a client may see. The database policy has the same rule; this holds even without it. */
export function clientNotes(notes: MarketingNoteRow[]): MarketingNoteRow[] {
  return notes.filter((n) => (CLIENT_NOTE_STATUSES as readonly string[]).includes(n.status));
}

export interface MonthTotals {
  views: number | null;
  saves: number | null;
  inquiries: number | null;
  showings: number | null;
}

const known = (row: { source: string }) => MARKETING_SOURCES.some((s) => s.key === row.source);
const sum = (values: (number | null)[]) =>
  values.reduce<number | null>((total, v) => (v === null ? total : (total ?? 0) + v), null);

/** The month's dated showings. 0 only when staff checked and there were none; otherwise null. */
function monthShowings(rows: Pick<MarketingRows, "showings" | "showingCounts">, month: string): number | null {
  const counted = rows.showingCounts.find((r) => r.month === month)?.showings;
  return counted ?? (rows.showings.some((r) => r.month === month && r.showings_checked) ? 0 : null);
}

/** Views, saves and inquries add up across sources. Showings come only from the boat's own dated log. */
export function monthTotals(rows: Pick<MarketingRows, "metrics" | "showings" | "showingCounts">, month: string): MonthTotals {
  const metrics = rows.metrics.filter((r) => r.month === month && known(r));
  return {
    views: sum(metrics.map((r) => r.views)),
    saves: sum(metrics.map((r) => r.saves)),
    inquiries: sum(metrics.map((r) => r.inquiries)),
    showings: monthShowings(rows, month),
  };
}

export function previousMonth(month: string): string {
  const d = new Date(month + "T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 10);
}

export interface Delta {
  direction: "up" | "down" | "same";
  previous: number;
}

/** Null when either month has no figure, so there is nothing to compare. */
export function monthDelta(current: number | null, previous: number | null): Delta | null {
  if (current === null || previous === null) return null;
  return { direction: current > previous ? "up" : current < previous ? "down" : "same", previous };
}

export function deltaText({ direction, previous }: Delta): string {
  if (direction === "same") return "Same as last month";
  return `${direction === "up" ? "Up" : "Down"} from ${previous.toLocaleString("en-US")} last month`;
}

export interface SourceLine {
  key: MarketingSource;
  label: string;
  subtitle: string | null;
  views: number | null;
  inquiries: number | null;
}

/** One line per source that has views or inquries that month. A recorded 0 counts as data. */
export function sourceLines(metrics: MarketingMetricsRow[], month: string): SourceLine[] {
  return MARKETING_SOURCES.flatMap(({ key, label, subtitle }) => {
    const row = metrics.find((r) => r.month === month && r.source === key);
    if (!row || (row.views === null && row.inquiries === null)) return [];
    return [{ key, label, subtitle, views: row.views, inquiries: row.inquiries }];
  });
}

export interface Kpi {
  label: string;
  value: number | null;
  delta: Delta | null;
}
export interface MarketingView {
  /** Null until a month has figures. */
  month: {
    title: string;
    updatedAt: string;
    kpis: Kpi[];
    sources: SourceLine[];
    note: string | null;
  } | null;
  askingPrice: { usd: number; change: string | null } | null;
}

const monthTitle = (month: string) =>
  new Date(month + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });

/** What the page shows: the newest month with figures. `listedPriceUsd` is used when no month has a price. */
export function marketingView(rows: MarketingRows, listedPriceUsd: number | null = null): MarketingView {
  // The newest price is today's price, even when that month's figures are not in yet.
  const priced = rows.showings.filter((r) => r.asking_price_usd !== null).sort((a, b) => b.month.localeCompare(a.month))[0];
  const usd = priced?.asking_price_usd ?? listedPriceUsd;
  const askingPrice = usd ? { usd, change: priced?.price_change_note?.trim() || null } : null;

  const month = rows.metrics
    .filter((r) => known(r) && (r.views !== null || r.saves !== null || r.inquiries !== null))
    .map((r) => r.month)
    .sort()
    .at(-1);
  if (!month) return { month: null, askingPrice };

  const now = monthTotals(rows, month);
  const before = monthTotals(rows, previousMonth(month));
  const kpi = (label: string, key: keyof MonthTotals): Kpi => ({ label, value: now[key], delta: monthDelta(now[key], before[key]) });
  const updatedAt = [...rows.metrics.filter(known), ...rows.showings]
    .filter((r) => r.month === month)
    .map((r) => r.updated_at)
    .reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
  return {
    month: {
      title: monthTitle(month),
      updatedAt,
      kpis: [kpi("Listing views", "views"), kpi("Saves", "saves"), kpi(INQUIRIES_LABEL, "inquiries"), kpi("Showings", "showings")],
      sources: sourceLines(rows.metrics, month),
      note: clientNotes(rows.notes).find((n) => n.month === month)?.note.trim() || null,
    },
    askingPrice,
  };
}

/** Short code that ties an ad or a post to one boat, such as "GY-3F9A1C". */
export function formatVesselTrackingTag(yachtId: string): string {
  return "GY-" + yachtId.replace(/[^0-9a-f]/gi, "").slice(0, 6).toUpperCase();
}
