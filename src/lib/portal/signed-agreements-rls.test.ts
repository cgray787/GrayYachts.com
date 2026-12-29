// Migration 015 on an isolated Postgres: what a signed-in person can read
// straight from the database, going around the site.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { CLIENT_FOLDERS, OWNER_ONLY_FOLDERS } from "./access";
import { afterAll, beforeAll, expect, it } from "vitest";

const file = (path: string) => readFileSync(new URL(`../../../supabase/${path}`, import.meta.url), "utf8");
const UP = file("migrations/015_portal_agreements_owners_only.sql");
const DOWN = file("rollbacks/015_portal_agreements_owners_only.down.sql");
// The live read policy today, taken from 014.
const live = file("migrations/014_perf_indexes_and_rls_cleanup.sql");
const LIVE_POLICIES = live.slice(live.indexOf("-- public.portal_vessel_documents ("), live.indexOf("-- public.portal_vessel_members ("));

const PEOPLE = ["direct owner", "owner", "co_owner", "spouse", "captain", "crew", "viewer", "", "no role", "removed owner", "stranger", "admin"];
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const personId = (name: string) => id(PEOPLE.indexOf(name) + 1);
const BOAT = id(100);
let db: PGlite;

/** Document titles this person can read directly. */
async function reads(name: string): Promise<string[]> {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [personId(name)]);
  await db.exec("set role authenticated");
  const { rows } = await db.query<{ title: string }>("select title from public.portal_vessel_documents order by title");
  await db.exec("reset role");
  return rows.map((r) => r.title);
}
const ALL = ["by-hand", "marketing", "offer", "signed-listing", "signed-other", "survey"];
const NOT_OWNER_ONLY = ["marketing", "survey"];

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    create table public.profiles(id uuid primary key, role text);
    create table public.yachts(id uuid primary key, user_id uuid, name text);
    alter table public.yachts enable row level security;
  `);
  await db.exec(file("migrations/010_portal_phase1_foundation.sql"));
  await db.exec(LIVE_POLICIES);
  // Live only allows four roles. Drop that check to prove unknown roles get nothing extra.
  await db.exec("alter table public.portal_vessel_members drop constraint portal_vessel_members_role_check; alter table public.portal_vessel_members alter column role drop not null;");
  for (const name of PEOPLE) await db.query("insert into public.profiles(id, role) values ($1, $2)", [personId(name), name === "admin" ? "admin" : "client"]);
  await db.query("insert into public.yachts values ($1, $2, 'Example')", [BOAT, personId("direct owner")]);
  for (const name of PEOPLE.slice(1, 10)) {
    const role = name === "no role" ? null : name === "removed owner" ? "owner" : name;
    await db.query("insert into public.portal_vessel_members(yacht_id, profile_id, role, revoked_at) values ($1, $2, $3, $4)", [BOAT, personId(name), role, name === "removed owner" ? "2026-12-01" : null]);
  }
  for (const [title, folder, source] of [["signed-listing", "listing_agreement", "graysign"], ["signed-other", "offers_closing", "graysign"], ["by-hand", "listing_agreement", "broker_upload"], ["offer", "offers_closing", "broker_upload"], ["survey", "survey_mechanical", "broker_upload"], ["marketing", "marketing_assets", "broker_upload"]]) {
    await db.query("insert into public.portal_vessel_documents(yacht_id, folder, client_visible, title, file_name, storage_path, source) values ($1, $2, true, $3, 'f.pdf', $3, $4)", [BOAT, folder, title, source]);
  }
}, 60000);
afterAll(() => db?.close());

it("today, a captain can read a signed agreement's row directly", async () => {
  expect(await reads("captain")).toEqual(ALL);
});

it("after 015, run twice, only owners, co-owners and staff can", async () => {
  await db.exec(UP);
  await db.exec(UP);
  for (const name of ["direct owner", "owner", "co_owner", "admin"]) expect([name, await reads(name)]).toEqual([name, ALL]);
  for (const name of ["spouse", "captain", "crew", "viewer", "", "no role"]) expect([name, await reads(name)]).toEqual([name, NOT_OWNER_ONLY]);
  for (const name of ["removed owner", "stranger"]) expect([name, await reads(name)]).toEqual([name, []]);
});

it("the database and the site keep the same folders for owners", async () => {
  await db.exec("begin; delete from public.portal_vessel_documents");
  for (const folder of CLIENT_FOLDERS) {
    await db.query("insert into public.portal_vessel_documents(yacht_id, folder, client_visible, title, file_name, storage_path, source) values ($1, $2, true, $2, 'f.pdf', $2, 'broker_upload')", [BOAT, folder]);
  }
  const captain = await reads("captain");
  const owner = await reads("owner");
  await db.exec("rollback");
  expect(owner).toEqual([...CLIENT_FOLDERS].sort());
  expect(captain).toEqual(CLIENT_FOLDERS.filter((f) => !(OWNER_ONLY_FOLDERS as readonly string[]).includes(f)).sort());
});

it("the public key cannot read documents or ask who owns a boat", async () => {
  await db.exec("set role anon");
  await expect(db.query("select title from public.portal_vessel_documents")).rejects.toThrow(/permission denied/);
  await expect(db.query(`select public.portal_is_vessel_owner('${BOAT}')`)).rejects.toThrow(/permission denied/);
  await db.exec("reset role");
});

it("the rollback, run twice, puts today's rule back and keeps every row", async () => {
  await db.exec(DOWN);
  await db.exec(DOWN);
  expect(await reads("captain")).toEqual(ALL);
  expect(await reads("removed owner")).toEqual([]);
});
