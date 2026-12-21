// Replays the portal migrations in isolated PGlite Postgres and proves the
// Phase 1 RLS rules: shared vessel access for active members, revocation,
// cross-vessel isolation, and exclusion of broker-only documents.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, afterAll, describe, expect, it } from "vitest";

const dir = new URL("../../../supabase/migrations/", import.meta.url);
const sql = (name: string) => readFileSync(new URL(name, dir), "utf8");

const OWNER_A = "00000000-0000-4000-8000-00000000000a";
const CO_OWNER = "00000000-0000-4000-8000-00000000000b";
const SPOUSE = "00000000-0000-4000-8000-00000000000c";
const CAPTAIN = "00000000-0000-4000-8000-00000000000d";
const REVOKED = "00000000-0000-4000-8000-00000000000e";
const OWNER_B = "00000000-0000-4000-8000-00000000000f";
const ADMIN = "00000000-0000-4000-8000-000000000011";

let db: PGlite;
let V1 = "";
let V2 = "";

async function as(user: string | null, role = "authenticated") {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? ""]);
  await db.exec("set role " + role);
}

async function rows<T = Record<string, unknown>>(q: string): Promise<T[]> {
  return (await db.query<T>(q)).rows;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
  `);
  for (const f of ["001_initial_schema.sql", "002_fix_rls_policies.sql", "003_add_engine_hours_and_policy_fixes.sql"]) {
    await db.exec(sql(f));
  }
  // Pre-existing in the repo migrations (002/003): the admin policies on
  // public.profiles look up public.profiles, which recurses for every read of
  // profiles, yachts, and documents. Whether production has the same policies
  // is UNVERIFIED. For this isolated test only, swap those admin checks for a
  // security definer lookup with the same meaning, so the Phase 1 policies can
  // be exercised. The migration file itself is not changed.
  await db.exec(`
    create function public.test_is_admin() returns boolean language sql stable security definer set search_path = public, pg_temp as
      $$ select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'admin') $$;
    grant execute on function public.test_is_admin() to authenticated, service_role;
    alter policy "Admins can view all profiles" on public.profiles using (public.test_is_admin());
    alter policy "Admins can manage all profiles" on public.profiles using (public.test_is_admin()) with check (public.test_is_admin());
  `);
  await db.exec(sql("010_portal_phase1_foundation.sql"));
  // Re-applying the additive migration must be harmless.
  await db.exec(sql("010_portal_phase1_foundation.sql"));

  const people = [OWNER_A, CO_OWNER, SPOUSE, CAPTAIN, REVOKED, OWNER_B, ADMIN];
  for (const p of people) {
    await db.query("insert into auth.users(id, email) values ($1, $2)", [p, p + "@example.invalid"]);
  }
  await db.query("update public.profiles set role = 'admin' where id = $1", [ADMIN]);
  V1 = (await db.query<{ id: string }>("insert into public.yachts(user_id, name) values ($1, 'Sea Sprite') returning id", [OWNER_A])).rows[0].id;
  V2 = (await db.query<{ id: string }>("insert into public.yachts(user_id, name) values ($1, 'North Wind') returning id", [OWNER_B])).rows[0].id;
  await db.query(
    `insert into public.portal_vessel_members(yacht_id, profile_id, role, revoked_at) values
     ($1, $2, 'co_owner', null), ($1, $3, 'spouse', null), ($1, $4, 'captain', null), ($1, $5, 'captain', now())`,
    [V1, CO_OWNER, SPOUSE, CAPTAIN, REVOKED],
  );
  const docs: [string, string, boolean, string | null, string][] = [
    [V1, "listing_agreement", true, null, "active"],
    [V1, "marketing_assets", true, null, "active"],
    [V1, "survey_mechanical", true, null, "active"],
    [V1, "offers_closing", true, null, "active"],
    [V1, "broker_only", false, null, "active"],
    [V1, "offers_closing", false, null, "active"],
    [V1, "listing_agreement", false, "broker_note", "active"],
    [V1, "marketing_assets", false, "comps", "active"],
    [V1, "survey_mechanical", false, "admin_link", "active"],
    [V1, "listing_agreement", true, null, "archived"],
    [V2, "listing_agreement", true, null, "active"],
  ];
  let n = 0;
  for (const [yacht, folder, visible, kind, status] of docs) {
    n += 1;
    await db.query(
      `insert into public.portal_vessel_documents
       (yacht_id, folder, client_visible, internal_kind, status, title, file_name, storage_path)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [yacht, folder, visible, kind, status, "t" + n, "f" + n + ".pdf", yacht + "/f" + n + ".pdf"],
    );
  }
}, 60000);

afterAll(async () => {
  await db?.close();
});

describe("portal phase 1 RLS", () => {
  it("migration is additive: no drops of tables or columns", () => {
    const text = sql("010_portal_phase1_foundation.sql").replace(/--[^\n]*/g, "");
    expect(text).not.toMatch(/drop\s+(table|column|schema)/i);
    expect(text).not.toMatch(/alter\s+table[^;]*drop/i);
    expect(text).not.toMatch(/jby_/i);
    expect(text).not.toMatch(/truncate|delete\s+from/i);
  });

  it.each([
    ["owner", OWNER_A],
    ["co-owner", CO_OWNER],
    ["spouse", SPOUSE],
    ["captain", CAPTAIN],
  ])("%s sees vessel 1 and only its four client-safe documents", async (_l, user) => {
    await as(user);
    expect((await rows<{ name: string }>("select name from public.yachts order by name")).map((r) => r.name)).toEqual(["Sea Sprite"]);
    const docs = await rows<{ folder: string }>("select folder from public.portal_vessel_documents order by folder");
    expect(docs.map((d) => d.folder)).toEqual(["listing_agreement", "marketing_assets", "offers_closing", "survey_mechanical"]);
  });

  it("revoked member sees nothing", async () => {
    await as(REVOKED);
    expect(await rows("select id from public.yachts")).toEqual([]);
    expect(await rows("select id from public.portal_vessel_documents")).toEqual([]);
  });

  it("vessel 2 owner cannot see vessel 1 or its documents", async () => {
    await as(OWNER_B);
    expect((await rows<{ name: string }>("select name from public.yachts")).map((r) => r.name)).toEqual(["North Wind"]);
    const docs = await rows<{ yacht_id: string }>("select yacht_id from public.portal_vessel_documents");
    expect(docs).toHaveLength(1);
    expect(docs[0].yacht_id).toBe(V2);
  });

  it("members cannot read other people's memberships", async () => {
    await as(CO_OWNER);
    const m = await rows<{ profile_id: string }>("select profile_id from public.portal_vessel_members");
    expect(m.map((r) => r.profile_id)).toEqual([CO_OWNER]);
  });

  it("members cannot add memberships or write documents", async () => {
    await as(CAPTAIN);
    await expect(
      db.query("insert into public.portal_vessel_members(yacht_id, profile_id, role) values ($1, $2, 'captain')", [V2, CAPTAIN]),
    ).rejects.toThrow(/permission denied|row-level security/);
    await expect(
      db.query(
        "insert into public.portal_vessel_documents(yacht_id, folder, title, file_name, storage_path) values ($1, 'listing_agreement', 'x', 'x.pdf', 'x/x.pdf')",
        [V1],
      ),
    ).rejects.toThrow(/permission denied|row-level security/);
    await expect(db.query("update public.portal_vessel_documents set client_visible = true")).rejects.toThrow(/permission denied/);
  });

  it("anonymous users cannot read portal tables", async () => {
    await as(null, "anon");
    await expect(db.query("select * from public.portal_vessel_members")).rejects.toThrow(/permission denied/);
    await expect(db.query("select * from public.portal_vessel_documents")).rejects.toThrow(/permission denied/);
  });

  it("admin sees every vessel document", async () => {
    await as(ADMIN);
    expect(await rows("select id from public.portal_vessel_documents")).toHaveLength(11);
  });

  it("database refuses to mark broker-only or internally marked documents client visible", async () => {
    await db.exec("reset role");
    await expect(
      db.query(
        "insert into public.portal_vessel_documents(yacht_id, folder, client_visible, title, file_name, storage_path) values ($1, 'broker_only', true, 'x', 'x.pdf', 'x/b.pdf')",
        [V1],
      ),
    ).rejects.toThrow(/visible_only_in_client_folders/);
    await expect(
      db.query(
        "insert into public.portal_vessel_documents(yacht_id, folder, client_visible, internal_kind, title, file_name, storage_path) values ($1, 'offers_closing', true, 'comps', 'x', 'x.pdf', 'x/c.pdf')",
        [V1],
      ),
    ).rejects.toThrow(/visible_only_in_client_folders/);
  });

  it("rejects unknown folders and roles", async () => {
    await db.exec("reset role");
    await expect(
      db.query(
        "insert into public.portal_vessel_documents(yacht_id, folder, title, file_name, storage_path) values ($1, 'comps', 'x', 'x.pdf', 'x/d.pdf')",
        [V1],
      ),
    ).rejects.toThrow(/check/);
    await expect(
      db.query("insert into public.portal_vessel_members(yacht_id, profile_id, role) values ($1, $2, 'guest')", [V2, SPOUSE]),
    ).rejects.toThrow(/check/);
  });
});
