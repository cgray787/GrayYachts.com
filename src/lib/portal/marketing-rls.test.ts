// Migration 018 on an isolated Postgres (PGlite), after the real 010, 015 and 017.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MARKETING_METRICS_COLUMNS, MARKETING_NOTES_COLUMNS, MARKETING_SHOWINGS_COLUMNS } from "./marketing";

const file = (p: string) => readFileSync(new URL(`../../../supabase/${p}`, import.meta.url), "utf8");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WHO = ["direct_owner", "owner", "co_owner", "spouse", "captain", "removed", "stranger", "admin"];
const BOAT = id(100), OTHER_BOAT = id(200);
const METRICS = "public.portal_marketing_monthly_metrics", SHOWINGS = "public.portal_marketing_monthly_showings", NOTES = "public.portal_marketing_monthly_notes";
const TABLES = [METRICS, SHOWINGS, NOTES];
let db: PGlite;

async function as<T>(name: string, work: () => Promise<T>): Promise<T> {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [name === "anon" ? "" : id(WHO.indexOf(name) + 1)]);
  await db.exec(`set role ${name === "anon" ? "anon" : "authenticated"}`);
  try {
    return await work();
  } finally {
    await db.exec("reset role");
  }
}
const sees = (name: string, boat: string) => as(name, async () => {
  const rows = async (columns: string, table: string) => (await db.query<{ status?: string }>(`select ${columns} from ${table} where yacht_id = $1 order by month`, [boat])).rows;
  return {
    metrics: (await rows(MARKETING_METRICS_COLUMNS, METRICS)).length,
    showings: (await rows(MARKETING_SHOWINGS_COLUMNS, SHOWINGS)).length,
    notes: (await rows(MARKETING_NOTES_COLUMNS, NOTES)).map((n) => n.status),
  };
});
const NOTHING = { metrics: 0, showings: 0, notes: [] };

describe("migration 018", () => {
  beforeAll(async () => {
    db = new PGlite();
    // Supabase grants new tables to everyone by default; the migration must take that back.
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth;
      create table auth.users(id uuid primary key, email text);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth, public to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      create table public.profiles(id uuid primary key, role text); create table public.yachts(id uuid primary key, user_id uuid, name text);`);
    await db.exec(file("migrations/010_portal_phase1_foundation.sql"));
    await db.exec(file("migrations/015_portal_agreements_owners_only.sql"));
    await db.exec(file("migrations/017_portal_listing_performance.sql"));
    for (const w of WHO) await db.query("insert into public.profiles values ($1, $2)", [id(WHO.indexOf(w) + 1), w === "admin" ? "admin" : "client"]);
    await db.query("insert into public.yachts values ($1, $2, 'Example'), ($3, null, 'Other Example')", [BOAT, id(1), OTHER_BOAT]);
    for (const w of ["owner", "co_owner", "spouse", "captain", "removed"]) await db.query("insert into public.portal_vessel_members(yacht_id, profile_id, role, revoked_at) values ($1,$2,$3,$4)", [BOAT, id(WHO.indexOf(w) + 1), w === "removed" ? "owner" : w, w === "removed" ? "2026-12-01" : null]);
    await db.exec(file("migrations/018_portal_monthly_marketing.sql"));
    await db.exec(file("migrations/018_portal_monthly_marketing.sql"));
    for (const boat of [BOAT, OTHER_BOAT]) await db.exec(`
      insert into ${METRICS}(yacht_id, month, source, views) values ('${boat}', '2026-12-01', 'boatwizard', 4), ('${boat}', '2026-12-01', 'yachtway', 2);
      insert into ${SHOWINGS}(yacht_id, month, showings) values ('${boat}', '2026-12-01', 1);
      insert into ${NOTES}(yacht_id, month, note, status) values ('${boat}', '2026-10-01', 'Sample', 'published'), ('${boat}', '2026-11-01', 'Sample', 'approved'), ('${boat}', '2026-12-01', 'Sample', 'draft');`);
  }, 60000);
  afterAll(() => db.close());

  it("shows owners and co-owners their own boat, with approved and published notes but no draft", async () => {
    for (const w of ["direct_owner", "owner", "co_owner"]) {
      expect([w, await sees(w, BOAT)]).toEqual([w, { metrics: 2, showings: 1, notes: ["published", "approved"] }]);
      expect([w, await sees(w, OTHER_BOAT)]).toEqual([w, NOTHING]);
    }
  });
  it("shows nothing to an unrelated client, a spouse, a captain or a removed owner", async () => {
    for (const w of ["stranger", "spouse", "captain", "removed"]) for (const boat of [BOAT, OTHER_BOAT]) expect([w, await sees(w, boat)]).toEqual([w, NOTHING]);
  });
  it("shows portal admins everything, drafts too", async () => {
    for (const boat of [BOAT, OTHER_BOAT]) expect(await sees("admin", boat)).toEqual({ metrics: 2, showings: 1, notes: ["published", "approved", "draft"] });
  });
  it("refuses the public key on every table", async () => {
    for (const t of TABLES) await expect(as("anon", () => db.query(`select 1 from ${t}`))).rejects.toThrow(/permission denied/);
  });
  it("refuses every write by an owner or co-owner", async () => {
    const inserts = [
      `insert into ${METRICS}(yacht_id, month, source, views) values ('${BOAT}', '2026-09-01', 'yachtway', 1)`,
      `insert into ${SHOWINGS}(yacht_id, month) values ('${BOAT}', '2026-09-01')`,
      `insert into ${NOTES}(yacht_id, month, note) values ('${BOAT}', '2026-09-01', 'Sample')`,
    ];
    const writes = [...inserts, ...TABLES.flatMap((t) => [`update ${t} set updated_at = now()`, `delete from ${t}`])];
    for (const w of ["direct_owner", "owner", "co_owner"]) for (const sql of writes) await expect(as(w, () => db.exec(sql))).rejects.toThrow(/permission denied/);
  });
  it("refuses figures that cannot be right", async () => {
    const metric = (month: string, source: string, views: number) => db.exec(`insert into ${METRICS}(yacht_id, month, source, views) values ('${BOAT}', '${month}', '${source}', ${views})`);
    await expect(metric("2026-09-02", "yachtway", 1)).rejects.toThrow(/check/);
    await expect(metric("2026-09-01", "yatco", 1)).rejects.toThrow(/check/);
    await expect(metric("2026-09-01", "yachtway", -1)).rejects.toThrow(/check/);
    await expect(metric("2026-12-01", "yachtway", 1)).rejects.toThrow(/duplicate key/);
  });
  it("rolls back, twice, and leaves 017 alone", async () => {
    await db.exec(file("rollbacks/018_portal_monthly_marketing.down.sql"));
    await db.exec(file("rollbacks/018_portal_monthly_marketing.down.sql"));
    for (const t of TABLES) expect((await db.query("select to_regclass($1) t", [t])).rows).toEqual([{ t: null }]);
    expect((await db.query("select to_regclass('public.portal_listing_status') is not null t")).rows).toEqual([{ t: true }]);
  });
});
