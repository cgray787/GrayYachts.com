import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MARKETING_SOURCES, clientNotes, deltaText, formatVesselTrackingTag, marketingView, monthDelta, monthTotals, previousMonth, sourceLines,
  type MarketingMetricsRow, type MarketingRows, type MarketingShowingCountRow, type MarketingShowingsRow,
} from "./marketing";
import { loadMarketing } from "./records-data";
import { FakeDb } from "./fake-db.test-helper";

const NOV = "2026-11-01", DEC = "2026-12-01";
const metric = (month: string, source: string, views: number | null, saves: number | null, inquiries: number | null, extra: object = {}): MarketingMetricsRow =>
  ({ month, source, views, saves, inquiries, updated_at: "2026-12-31T18:00:00Z", ...extra });
const counted = (month: string, showings: number): MarketingShowingCountRow => ({ month, showings });
const monthly = (month: string, extra: Partial<MarketingShowingsRow> = {}): MarketingShowingsRow =>
  ({ month, showings_checked: false, asking_price_usd: null, price_change_note: null, updated_at: "2026-12-30T18:00:00Z", ...extra });
const note = (month: string, status: string) => ({ month, status, note: `${status} note` });

const SAMPLE: MarketingRows = {
  metrics: [
    metric(NOV, "boatwizard", 3200, 100, 18),
    metric(DEC, "fb_ig_organic", 400, 20, 2),
    metric(DEC, "boatwizard", 2000, 60, 10),
    metric(DEC, "yachtway", 800, 40, 4),
    metric(DEC, "fb_marketplace", 800, null, 8),
  ],
  showings: [monthly(DEC, { asking_price_usd: 450000, price_change_note: "Reduced from $475,000 to $450,000 on Dec 8." })],
  showingCounts: [counted(NOV, 4), counted(DEC, 6)],
  notes: [note(DEC, "approved")],
};

describe("marketing sources", () => {
  it("are exactly the seven approved ones, the same as the database allows, with no YATCO", () => {
    expect(MARKETING_SOURCES.map((s) => [s.key, s.label])).toEqual([
      ["boatwizard", "BoatWizard"], ["yachtway", "YachtWay"], ["fb_marketplace", "Facebook Marketplace"],
      ["fb_ig_organic", "Facebook and Instagram posts"], ["meta_ads", "Facebook and Instagram ads"],
      ["google_ads", "Google ads"], ["grayyachts_site", "grayyachts.com"],
    ]);
    expect(MARKETING_SOURCES.filter((s) => s.subtitle).map((s) => s.subtitle)).toEqual(["(YachtWorld, Boat Trader, boats.com)"]);
    const sql = readFileSync(new URL("../../../supabase/migrations/018_portal_monthly_marketing.sql", import.meta.url), "utf8");
    const allowed = sql.match(/source in \(([^)]*)\)/)![1].match(/\w+/g);
    expect(allowed).toEqual(MARKETING_SOURCES.map((s) => s.key));
  });
  it("hides a source with no views and no inquries that month, and keeps a real zero", () => {
    const rows = [metric(DEC, "google_ads", null, 5, null), metric(NOV, "meta_ads", 9, null, 1), metric(DEC, "yachtway", 0, null, null), metric(DEC, "boatwizard", null, null, 3), metric(DEC, "yatco", 50, 1, 1)];
    expect(sourceLines(rows, DEC).map((s) => [s.key, s.views, s.inquiries])).toEqual([["boatwizard", null, 3], ["yachtway", 0, null]]);
  });
});

describe("monthly totals", () => {
  it("adds views, saves and inquries across sources for that month only", () => {
    expect(monthTotals(SAMPLE, DEC)).toEqual({ views: 4000, saves: 120, inquiries: 24, showings: 6 });
  });
  it("counts showings once per boat, never from the source rows", () => {
    const metrics = [metric(DEC, "boatwizard", 1, 1, 1, { showings: 3 }), metric(DEC, "yachtway", 1, 1, 1, { showings: 3 })];
    expect(monthTotals({ metrics, showings: [], showingCounts: [counted(DEC, 4)] }, DEC).showings).toBe(4);
    expect(monthTotals({ metrics, showings: [], showingCounts: [] }, DEC).showings).toBeNull();
  });
  it("is blank until showings are dated or checked, and 0 only when checked with none", () => {
    const showings = (rows: MarketingShowingsRow[], ...showingCounts: MarketingShowingCountRow[]) => monthTotals({ metrics: [], showings: rows, showingCounts }, DEC).showings;
    const checked = { showings_checked: true };
    expect(showings([])).toBeNull();
    expect(showings([monthly(DEC)])).toBeNull();
    expect(showings([monthly(NOV, checked)], counted(NOV, 2))).toBeNull();
    expect(showings([monthly(DEC, checked)])).toBe(0);
    expect(showings([monthly(DEC, checked)], counted(DEC, 3))).toBe(3);
    expect(showings([monthly(DEC)], counted(DEC, 3))).toBe(3);
  });
  it("compares showings with last month only when both are known", () => {
    const delta = (...showings: MarketingShowingsRow[]) => marketingView({ ...SAMPLE, showings, showingCounts: [counted(DEC, 2)] }).month?.kpis.at(-1)?.delta;
    expect(delta()).toBeNull();
    expect(delta(monthly(NOV, { showings_checked: true }))).toEqual({ direction: "up", previous: 0 });
  });
  it("never counts ad clicks as views", () => {
    const metrics = [metric(DEC, "meta_ads", 100, null, 1, { clicks: 40 }), metric(DEC, "google_ads", null, null, 2, { clicks: 70 })];
    expect(monthTotals({ metrics, showings: [], showingCounts: [] }, DEC)).toEqual({ views: 100, saves: null, inquiries: 3, showings: null });
  });
  it("leaves out a source that is not one of the seven", () => {
    expect(monthTotals({ metrics: [metric(DEC, "yatco", 50, 1, 1)], showings: [], showingCounts: [] }, DEC).views).toBeNull();
  });
});

describe("change from last month", () => {
  it.each([
    [4000, 3200, "Up from 3,200 last month"],
    [3, 5, "Down from 5 last month"],
    [7, 7, "Same as last month"],
    [0, 0, "Same as last month"],
    [6, 0, "Up from 0 last month"],
  ])("%i after %i reads %s", (now, before, text) => expect(deltaText(monthDelta(now, before)!)).toBe(text));
  it("is left out when either month has no figure", () => {
    expect([monthDelta(5, null), monthDelta(null, 5)]).toEqual([null, null]);
  });
  it("compares only with the month right before, across a new year too", () => {
    expect([previousMonth("2027-01-01"), previousMonth("2026-03-01")]).toEqual([DEC, "2026-02-01"]);
    const gap = marketingView({ metrics: [metric("2026-10-01", "yachtway", 5, 5, 5), metric(DEC, "yachtway", 9, 9, 9)], showings: [], showingCounts: [], notes: [] });
    expect(gap.month?.kpis.every((k) => k.delta === null)).toBe(true);
  });
});

describe("the page", () => {
  it("shows the newest month with figures", () => {
    const { month, askingPrice } = marketingView(SAMPLE);
    expect(month).toMatchObject({ title: "December 2026", updatedAt: "2026-12-31T18:00:00Z", note: "approved note" });
    expect(month?.kpis.map((k) => [k.label, k.value, k.delta?.previous])).toEqual([["Listing views", 4000, 3200], ["Saves", 120, 100], ["Inquries", 24, 18], ["Showings", 6, 4]]);
    expect(month?.sources.map((s) => s.key)).toEqual(["boatwizard", "yachtway", "fb_marketplace", "fb_ig_organic"]);
    expect(askingPrice).toEqual({ usd: 450000, change: "Reduced from $475,000 to $450,000 on Dec 8." });
  });
  it("stays on the last full month while the next has only a price or blank rows", () => {
    const view = marketingView({ ...SAMPLE, metrics: [...SAMPLE.metrics, metric("2027-01-01", "yachtway", null, null, null)], showings: [...SAMPLE.showings, monthly("2027-01-01", { asking_price_usd: 440000 })] });
    expect([view.month?.title, view.askingPrice]).toEqual(["December 2026", { usd: 440000, change: null }]);
  });
  it("never shows a draft note, or another month's", () => {
    expect(clientNotes([note(DEC, "draft"), note(DEC, "approved"), note(DEC, "published"), note(DEC, "other")]).map((n) => n.status)).toEqual(["approved", "published"]);
    const shownNote = (...notes: MarketingRows["notes"]) => marketingView({ ...SAMPLE, notes }).month?.note;
    expect([shownNote(note(DEC, "draft")), shownNote(note(NOV, "published")), shownNote(note(DEC, "published"))]).toEqual([null, null, "published note"]);
  });
  it("is empty without figures, and still has the price", () => {
    const none: MarketingRows = { metrics: [], showings: [], showingCounts: [], notes: [note(DEC, "approved")] };
    expect(marketingView(none)).toEqual({ month: null, askingPrice: null });
    expect(marketingView(none, 300000).askingPrice).toEqual({ usd: 300000, change: null });
    expect(marketingView({ ...none, showings: [monthly(DEC, { asking_price_usd: 250000 })] }, 300000)).toEqual({ month: null, askingPrice: { usd: 250000, change: null } });
  });
  it("makes a boat's tracking tag", () => {
    expect(formatVesselTrackingTag("3f9a1c00-0000-4000-8000-000000000001")).toBe("GY-3F9A1C");
  });
});

describe("loading", () => {
  const boat = (role: string) => ({ id: "b", role }) as never;
  const db = new FakeDb({
    portal_marketing_monthly_metrics: [{ yacht_id: "b", ...metric(DEC, "yachtway", 1, 1, 1) }, { yacht_id: "other", ...metric(DEC, "yachtway", 9, 9, 9) }],
    portal_marketing_monthly_showing_counts: [{ yacht_id: "b", ...counted(DEC, 2) }, { yacht_id: "other", ...counted(DEC, 9) }],
    portal_marketing_monthly_notes: [{ yacht_id: "b", ...note(DEC, "draft") }],
  }) as never;
  const failing = (code: string, only?: string) => {
    const answer = (value: object) => { const result = Object.assign(Promise.resolve(value), { eq: () => result, in: () => result }); return result; };
    return { from: (table: string) => ({ select: () => answer(only && table !== only ? { data: [], error: null, count: 0 } : { data: null, error: { code }, count: null }) }) } as never;
  };
  it("gives owners and co-owners their own boat only, without drafts", async () => {
    for (const role of ["owner", "co_owner"]) {
      const rows = await loadMarketing(db, boat(role));
      expect(rows).toMatchObject({ metrics: [{ yacht_id: "b" }], showings: [], showingCounts: [{ yacht_id: "b", showings: 2 }], notes: [] });
    }
    for (const role of ["spouse", "captain", "member"]) expect(await loadMarketing(db, boat(role))).toBe("off");
  });
  it("is off before the migration, and says so when it cannot load", async () => {
    expect(await loadMarketing(failing("PGRST205"), boat("owner"))).toBe("off");
    expect(await loadMarketing(failing("42P01"), boat("owner"))).toBe("off");
    expect(await loadMarketing(failing("500"), boat("owner"))).toBeNull();
    const counts = "portal_marketing_monthly_showing_counts";
    expect(await loadMarketing(failing("PGRST205", counts), boat("owner"))).toBe("off");
    expect(await loadMarketing(failing("500", counts), boat("owner"))).toBeNull();
  });
});
