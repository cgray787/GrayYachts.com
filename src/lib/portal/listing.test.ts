import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasDaily, LISTING_STATS_COLUMNS, LISTING_STATUS_COLUMNS, listingView, metricLabel, sourceInfo, type Listing, type ListingStatsRow } from "./listing";
import { loadListing } from "./records-data";
import { FakeDb } from "./fake-db.test-helper";

const row = (source: string, start: string, end: string, f: Partial<ListingStatsRow>): ListingStatsRow => ({ yacht_id: "b", source, period_start: start, period_end: end, views: null, saves: null, clicks: null, inquiries: null, ...f });
const listing = (sources: string[], stats: ListingStatsRow[]): Listing => ({
  today: "2026-12-31", stats,
  status: { yacht_id: "b", published: true, listing_slug: null, asking_price_usd: null, listed_on: null, sources, showings: null, offers: 0, note: null, note_updated_at: null },
});

describe("listing figures", () => {
  it("adds up days inside the range only, and keeps an unknown figure unknown", () => {
    const l = listing(["google"], [row("google", "2026-12-31", "2026-12-31", { views: 5 }), row("google", "2026-12-25", "2026-12-25", { views: 7, inquiries: 1 }), row("google", "2026-12-24", "2026-12-24", { views: 100 })]);
    const v = listingView(l, 7);
    expect(v.boxes[0].figures).toEqual({ views: 12, saves: null, clicks: null, inquiries: 1 });
    expect(v.totals.views).toEqual({ value: 12, note: "From Google" });
    expect(v.lines[0].values).toEqual([7, null, null, null, null, null, 5]);
    expect(listingView(l, 30).totals.views?.value).toBe(112);
  });
  it("shows a report with its own dates and never adds it to other dates", () => {
    const dec = row("boatwizard", "2026-12-01", "2026-12-30", { views: 400, inquiries: 3 });
    const alone = listingView(listing(["boatwizard", "yachtway"], [row("boatwizard", "2026-11-01", "2026-11-30", { views: 9 }), dec]), 30);
    expect(alone.boxes.map((b) => [b.basis, b.dates])).toEqual([["period", "Dec 1 to Dec 30"], ["none", null]]);
    expect(alone.totals.views).toEqual({ value: 400, note: "From BoatWizard, Dec 1 to Dec 30" });
    const mixed = listingView(listing(["boatwizard", "google"], [dec, row("google", "2026-12-30", "2026-12-30", { views: 5 })]), 30);
    expect(mixed.totals).toEqual({ views: null, inquiries: { value: 3, note: "From BoatWizard, Dec 1 to Dec 30" } });
    expect(listingView(listing(["boatwizard", "meta"], [dec, row("meta", "2026-12-01", "2026-12-15", { views: 5 })]), 30).totals.views).toBeNull();
  });
  it("names the year on a report from another year", () => {
    const l = listing(["meta"], [row("meta", "2025-12-01", "2025-12-30", { views: 9 })]);
    expect(listingView(l, 30).boxes[0].dates).toBe("Dec 1, 2025 to Dec 30, 2025");
  });
  it("shows nothing it was not given, and names new places", () => {
    const v = listingView(listing(["boatwizard", "boat_international"], []), 30);
    expect([v.totals.views, v.lines.length, v.boxes[1].label]).toEqual([null, 0, "Boat International"]);
    expect(hasDaily(listing(["meta"], [row("google", "2026-12-30", "2026-12-30", { views: 1 })]))).toBe(false);
    expect([metricLabel("meta", "inquiries"), metricLabel("constructor", "views"), sourceInfo("constructor").label]).toEqual(["Messages", "Views", "Constructor"]);
  });
  it("is off for a captain, before it is published, and before the tables exist", async () => {
    const boat = { id: "b", role: "owner" } as never;
    const db = (published: boolean) => { const f = new FakeDb({ portal_listing_status: [{ ...listing([], []).status, published }] }); return { from: (t: string) => Object.assign(f.from(t), { gte() { return this; } }) } as never; };
    expect(await loadListing(db(true), { id: "b", role: "captain" } as never)).toBe("off");
    expect(await loadListing(db(false), boat)).toBe("off");
    expect(await loadListing(db(true), boat)).toMatchObject({ status: { published: true }, stats: [] });
    const missing = { from: () => ({ select: () => ({ eq: async () => ({ data: null, error: { code: "PGRST205" }, count: null }) }) }) };
    expect(await loadListing(missing as never, boat)).toBe("off");
  });
});

// Migration 017 on an isolated Postgres.
const file = (p: string) => readFileSync(new URL(`../../../supabase/${p}`, import.meta.url), "utf8");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WHO = ["owner", "co_owner", "spouse", "captain", "removed", "stranger", "admin"];
let db: PGlite;
async function sees(name: string) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id(WHO.indexOf(name) + 1)]);
  await db.exec("set role authenticated");
  const a = await db.query(`select ${LISTING_STATUS_COLUMNS} from public.portal_listing_status`), b = await db.query(`select ${LISTING_STATS_COLUMNS} from public.portal_listing_stats`);
  await db.exec("reset role");
  return [a.rows.length, b.rows.length];
}
describe("migration 017", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth;
      create table auth.users(id uuid primary key, email text);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth, public to anon, authenticated, service_role;
      create table public.profiles(id uuid primary key, role text); create table public.yachts(id uuid primary key, user_id uuid, name text);`);
    await db.exec(file("migrations/010_portal_phase1_foundation.sql"));
    await db.exec(file("migrations/015_portal_agreements_owners_only.sql"));
    for (const w of WHO) await db.query("insert into public.profiles values ($1, $2)", [id(WHO.indexOf(w) + 1), w === "admin" ? "admin" : "client"]);
    await db.query("insert into public.yachts values ($1, null, 'Example')", [id(100)]);
    for (const w of ["owner", "co_owner", "spouse", "captain", "removed"]) await db.query("insert into public.portal_vessel_members(yacht_id, profile_id, role, revoked_at) values ($1,$2,$3,$4)", [id(100), id(WHO.indexOf(w) + 1), w === "removed" ? "owner" : w, w === "removed" ? "2026-12-01" : null]);
    await db.exec(file("migrations/017_portal_listing_performance.sql"));
    await db.exec(file("migrations/017_portal_listing_performance.sql"));
    await db.exec(`insert into public.portal_listing_status(yacht_id) values ('${id(100)}');
      insert into public.portal_listing_stats(yacht_id, source, period_start, period_end, views) values ('${id(100)}', 'google', '2026-12-30', '2026-12-30', 4);`);
  }, 60000);
  afterAll(() => db.close());

  it("shows nothing until published, then only to owners, co-owners and staff", async () => {
    for (const w of WHO) expect([w, await sees(w)]).toEqual([w, w === "admin" ? [1, 1] : [0, 0]]);
    await db.exec("update public.portal_listing_status set published = true");
    for (const w of WHO) expect([w, await sees(w)]).toEqual([w, ["owner", "co_owner", "admin"].includes(w) ? [1, 1] : [0, 0]]);
  });
  it("nobody signed in can write, and the public key cannot read", async () => {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id(1)]);
    await db.exec("set role authenticated");
    await expect(db.exec("update public.portal_listing_status set offers = 9")).rejects.toThrow(/permission denied/);
    await expect(db.exec("delete from public.portal_listing_stats")).rejects.toThrow(/permission denied/);
    await db.exec("reset role; set role anon");
    await expect(db.query("select 1 from public.portal_listing_stats")).rejects.toThrow(/permission denied/);
    await db.exec("reset role");
  });
  it("refuses empty rows, negative figures and backwards dates, and rolls back twice", async () => {
    const add = (cols: string, vals: string) => db.exec(`insert into public.portal_listing_stats(yacht_id, source, period_start, period_end${cols}) values ('${id(100)}', 'meta', ${vals})`);
    await expect(add("", "'2026-12-01','2026-12-02'")).rejects.toThrow(/has_figure/);
    await expect(add(", views", "'2026-12-01','2026-12-02', -1")).rejects.toThrow(/check/);
    await expect(add(", views", "'2026-12-03','2026-12-02', 1")).rejects.toThrow(/period/);
    await db.exec(file("rollbacks/017_portal_listing_performance.down.sql"));
    await db.exec(file("rollbacks/017_portal_listing_performance.down.sql"));
    expect((await db.query("select to_regclass('public.portal_listing_stats') t")).rows).toEqual([{ t: null }]);
  });
});
