// Two boats on an isolated in-process Postgres (PGlite), with the real portal
// policies: what a signed-in person can read straight from the database by
// document id, going around the site. signed-agreements-rls.test.ts covers the
// roles on one boat; this covers the second boat and people on both.
//
// PGlite has one connection, so its transactions take turns. The last test
// proves an identity does not outlast its transaction, not true parallelism.
// Synthetic data.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

const file = (name: string) => readFileSync(new URL(`../../../supabase/migrations/${name}`, import.meta.url), "utf8");

/** The document policies out of migration 014. Fails if its section comments ever move or change. */
function documentPolicies() {
  const sql = file("014_perf_indexes_and_rls_cleanup.sql");
  const start = sql.indexOf("-- public.portal_vessel_documents (");
  const end = sql.indexOf("-- public.portal_vessel_members (");
  expect(start, "start marker in migration 014").toBeGreaterThanOrEqual(0);
  expect(end, "end marker in migration 014").toBeGreaterThanOrEqual(0);
  expect(end, "end marker comes after the start marker").toBeGreaterThan(start);
  const section = sql.slice(start, end);
  expect(section).toMatch(/^create policy "[^"]+" on public\.portal_vessel_documents\b/im);
  return section;
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BOAT = { a: id(101), b: id(102) };
const PEOPLE = ["ownerA", "coOwnerA", "captainA", "spouseA", "ownerB", "mixed", "removedA"] as const;
type Person = (typeof PEOPLE)[number];
const personId = (p: Person) => id(PEOPLE.indexOf(p) + 1);

const DOCS = (["a", "b"] as const).flatMap((boat, i) =>
  ([["signed", "listing_agreement", "graysign"], ["signed-elsewhere", "marketing_assets", "graysign"], ["offer", "offers_closing", "broker_upload"], ["survey", "survey_mechanical", "broker_upload"]] as const).map(
    ([kind, folder, source], n) => ({ id: id(200 + i * 10 + n), boat, title: `${boat}-${kind}`, folder, source }),
  ),
);
const all = (boat: "a" | "b") => DOCS.filter((d) => d.boat === boat).map((d) => d.title);
const EXPECTED: Record<Person, string[]> = {
  ownerA: all("a"),
  coOwnerA: all("a"),
  captainA: ["a-survey"],
  spouseA: ["a-survey"],
  ownerB: all("b"),
  mixed: ["a-survey", ...all("b")], // Captain on A, co-owner of B.
  removedA: [],
};

let db: PGlite;

/** Documents this person gets when asking for every id on both boats, one by one. */
const readsById = (p: Person) =>
  db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [personId(p)]);
    await tx.exec("set local role authenticated");
    const found: string[] = [];
    for (const d of DOCS) {
      const { rows } = await tx.query<{ title: string }>("select title from public.portal_vessel_documents where id = $1", [d.id]);
      found.push(...rows.map((r) => r.title));
    }
    return found;
  });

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
  await db.exec(file("010_portal_phase1_foundation.sql"));
  await db.exec(file("011_portal_phase1_grants_hardening.sql"));
  await db.exec(documentPolicies());
  await db.exec(file("015_portal_agreements_owners_only.sql"));
  for (const p of PEOPLE) await db.query("insert into public.profiles values ($1, 'client')", [personId(p)]);
  await db.query("insert into public.yachts values ($1, $2, 'Example Alpha'), ($3, $4, 'Example Bravo')", [BOAT.a, personId("ownerA"), BOAT.b, personId("ownerB")]);
  for (const [p, boat, role, revoked] of [
    ["coOwnerA", "a", "co_owner", null], ["captainA", "a", "captain", null], ["spouseA", "a", "spouse", null],
    ["mixed", "a", "captain", null], ["mixed", "b", "co_owner", null], ["removedA", "a", "co_owner", "2026-12-01"],
  ] as const) {
    await db.query("insert into public.portal_vessel_members(yacht_id, profile_id, role, revoked_at) values ($1, $2, $3, $4)", [BOAT[boat], personId(p), role, revoked]);
  }
  for (const d of DOCS) {
    await db.query(
      "insert into public.portal_vessel_documents(id, yacht_id, folder, client_visible, title, file_name, storage_path, source) values ($1, $2, $3, true, $4, 'f.pdf', $4, $5)",
      [d.id, BOAT[d.boat], d.folder, d.title, d.source],
    );
  }
}, 60000);
afterAll(() => db?.close());

it.each(PEOPLE)("%s reads by document id only what they may see, on both boats", async (p) => {
  expect(await readsById(p)).toEqual(EXPECTED[p]);
});

it("requests from everyone queued together keep their own identity, and none is left behind", async () => {
  const order = [...PEOPLE, ...[...PEOPLE].reverse()];
  const results = await Promise.all(order.map(readsById));
  order.forEach((p, i) => expect([p, results[i]]).toEqual([p, EXPECTED[p]]));
  const { rows } = await db.query<{ who: string | null }>("select auth.uid() as who");
  expect(rows).toEqual([{ who: null }]);
});
