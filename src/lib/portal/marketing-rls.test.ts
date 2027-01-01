// Migration 018 on an isolated Postgres (PGlite), after the real 010, 015 and 017.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MARKETING_METRICS_COLUMNS, MARKETING_NOTES_COLUMNS, MARKETING_SHOWING_COUNTS_COLUMNS, MARKETING_SHOWINGS_COLUMNS } from "./marketing";

const file = (p: string) => readFileSync(new URL(`../../../supabase/${p}`, import.meta.url), "utf8");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const WHO = ["direct_owner", "owner", "co_owner", "spouse", "captain", "removed", "stranger", "admin"];
const BOAT = id(100), OTHER_BOAT = id(200);
const METRICS = "public.portal_marketing_monthly_metrics", SHOWINGS = "public.portal_marketing_monthly_showings", NOTES = "public.portal_marketing_monthly_notes";
const LOG = "public.portal_marketing_showings_log", COUNTS = "public.portal_marketing_monthly_showing_counts";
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
      insert into ${SHOWINGS}(yacht_id, month, showings_checked) values ('${boat}', '2026-12-01', true);
      insert into ${LOG}(yacht_id, shown_on, staff_note) values ('${boat}', '2026-11-01', null), ('${boat}', '2026-11-30', null), ('${boat}', '2026-12-31', 'Staff only sample');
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
  it("gives owners and co-owners their own boat's showings per month, and admins every boat's", async () => {
    // No filter on the boat: the view itself must leave the others out.
    const counts = (name: string) => as(name, async () => (await db.query(`select yacht_id, month::text, showings from ${COUNTS} order by yacht_id, month`)).rows);
    const of = (boat: string) => [{ yacht_id: boat, month: "2026-11-01", showings: 2 }, { yacht_id: boat, month: "2026-12-01", showings: 1 }];
    for (const w of ["direct_owner", "owner", "co_owner"]) expect([w, await counts(w)]).toEqual([w, of(BOAT)]);
    for (const w of ["spouse", "captain", "removed", "stranger"]) expect([w, await counts(w)]).toEqual([w, []]);
    expect(await counts("admin")).toEqual([...of(BOAT), ...of(OTHER_BOAT)]);
    expect((await as("owner", () => db.query(`select ${MARKETING_SHOWING_COUNTS_COLUMNS} from ${COUNTS}`))).rows).toHaveLength(2);
  });
  it("has nothing but the boat, the month and the count in the view", async () => {
    const { rows } = await db.query<{ column_name: string }>("select column_name from information_schema.columns where table_name = $1 order by ordinal_position", [COUNTS.split(".")[1]]);
    expect(rows.map((r) => r.column_name)).toEqual(["yacht_id", "month", "showings"]);
  });
  it("does not run a reader's own filter on another boat's showings", async () => {
    // Stable and cheap, so without security_barrier Postgres would run it before the view's own rule.
    await db.exec(`create function public.probe(y uuid) returns boolean language plpgsql stable cost 0.0001 as
      $$ begin if y = '${OTHER_BOAT}' then raise exception 'saw another boat'; end if; return true; end $$;`);
    expect((await as("owner", () => db.query(`select 1 from ${COUNTS} where public.probe(yacht_id)`))).rows).toHaveLength(2);
  });
  it("keeps the log and its staff notes to the service role", async () => {
    for (const w of [...WHO, "anon"]) for (const sql of [`select 1 from ${LOG}`, `select staff_note from ${LOG}`, `select count(*) from ${LOG}`, `insert into ${LOG}(yacht_id, shown_on) values ('${BOAT}', '2026-12-02')`, `update ${LOG} set staff_note = null`, `delete from ${LOG}`])
      await expect(as(w, () => db.query(sql))).rejects.toThrow(/permission denied/);
    // Even if a grant came back by mistake, no policy lets a signed-in person see a row.
    await db.exec(`grant select on ${LOG} to authenticated`);
    try {
      for (const w of WHO) expect((await as(w, () => db.query(`select 1 from ${LOG}`))).rows).toEqual([]);
    } finally {
      await db.exec(`revoke select on ${LOG} from authenticated`);
    }
    await db.exec("set role service_role");
    try {
      expect((await db.query(`select staff_note from ${LOG} where staff_note is not null`)).rows).toHaveLength(2);
      // It owns no boat, so the view would always look empty to it.
      await expect(db.query(`select 1 from ${COUNTS}`)).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec("reset role");
    }
  });
  it("refuses a showing with no date or an overlong note", async () => {
    await expect(db.exec(`insert into ${LOG}(yacht_id) values ('${BOAT}')`)).rejects.toThrow(/null value/);
    await expect(db.exec(`insert into ${LOG}(yacht_id, shown_on, staff_note) values ('${BOAT}', '2026-12-02', repeat('x', 201))`)).rejects.toThrow(/check/);
  });
  it("refuses the public key on every table and the view", async () => {
    for (const t of [...TABLES, LOG, COUNTS]) await expect(as("anon", () => db.query(`select 1 from ${t}`))).rejects.toThrow(/permission denied/);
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
    for (const t of [...TABLES, LOG, COUNTS]) expect((await db.query("select to_regclass($1) t", [t])).rows).toEqual([{ t: null }]);
    expect((await db.query("select to_regclass('public.portal_listing_status') is not null t")).rows).toEqual([{ t: true }]);
  });
});
