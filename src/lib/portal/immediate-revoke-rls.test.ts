// Migration 016 on an isolated Postgres: what a removed person's still-valid
// token can do straight against the database and Storage, going around the site.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const file = (path: string) => readFileSync(new URL(`../../../supabase/${path}`, import.meta.url), "utf8");
const UP = file("migrations/016_portal_immediate_revoke.sql");
const DOWN = file("rollbacks/016_portal_immediate_revoke.down.sql");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const OWNER = id(1);
const MEMBER = id(2);
const ADMIN = id(3);
const GHOST = id(9); // has a token but no auth.users row (hard deleted)
const BOAT = id(100);
const ADMIN_EMAIL = "connorgray41@gmail.com"; // the address the fb_* policies name
const emailOf = (user: string | null) => (user === ADMIN ? ADMIN_EMAIL : `${user ?? "nobody"}@example.invalid`);

// Definitions copied from the read-only snapshot of the live database
// (pg_policies). The starting state and the rollback must match them exactly.
const PROFILE_ADMIN =
  "(EXISTS ( SELECT 1\n   FROM profiles\n  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.role = 'admin'::text))))";
const EMAIL_ADMIN = "((( SELECT auth.jwt() AS jwt) ->> 'email'::text) = 'connorgray41@gmail.com'::text)";
const SNAPSHOT = (
  [
    ["content_drafts", "Admin full access to content_drafts", "ALL", PROFILE_ADMIN, PROFILE_ADMIN],
    ["fb_lead_messages", "fb_lead_messages_admin_all", "ALL", EMAIL_ADMIN, EMAIL_ADMIN],
    ["fb_leads", "fb_leads_admin_all", "ALL", EMAIL_ADMIN, EMAIL_ADMIN],
    ["prospects", "Admin full access to prospects", "ALL", PROFILE_ADMIN, PROFILE_ADMIN],
    ["qa_reviews", "qa_reviews_authenticated_select", "SELECT", "true", null],
  ] as const
).map(([tablename, policyname, cmd, qual, with_check]) => ({
  schemaname: "public",
  tablename,
  policyname,
  permissive: "PERMISSIVE",
  roles: "{authenticated}",
  cmd,
  qual,
  with_check,
}));

// The policies on these tables and on storage.objects, by name, as the live
// database had them before 016 (read-only catalog snapshot).
const LIVE_POLICY_NAMES = [
  "activity_log: Users can view own activity",
  "content_drafts: Admin full access to content_drafts",
  "documents: Users can view own documents",
  "fb_lead_messages: fb_lead_messages_admin_all",
  "fb_leads: fb_leads_admin_all",
  "lead_jobs: lead_jobs_operator",
  "maintenance_records: Users can view own maintenance",
  "objects: documents_delete_own",
  "objects: documents_insert_own",
  "objects: documents_select_own",
  "objects: documents_update_own",
  "portal_vessel_documents: Admins and vessel members can view vessel documents",
  "portal_vessel_documents: Admins can delete vessel documents",
  "portal_vessel_documents: Admins can insert vessel documents",
  "portal_vessel_documents: Admins can update vessel documents",
  "portal_vessel_members: Admins and members can view vessel memberships",
  "portal_vessel_members: Admins can delete vessel members",
  "portal_vessel_members: Admins can insert vessel members",
  "portal_vessel_members: Admins can update vessel members",
  "profiles: Users can update own profile",
  "profiles: Users can view own profile",
  "prospects: Admin full access to prospects",
  "qa_reviews: qa_reviews_authenticated_select",
  "qa_reviews: qa_reviews_service_all",
  "service_providers: Anyone can view providers",
  "yachts: Users and vessel members can view yachts",
  "yachts: Users can delete own yachts",
  "yachts: Users can insert own yachts",
  "yachts: Users can update own yachts",
];

let db: PGlite;

async function rows<T = Record<string, unknown>>(q: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(q, params)).rows;
}

async function as(user: string | null, role = "authenticated") {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user ?? ""]);
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: user, email: emailOf(user) })]);
  await db.exec("set role " + role);
}

/** Change a login the way the Auth server would, leaving the token as it is. */
async function setLogin(user: string, set: string) {
  await db.exec("reset role");
  await db.query(`update auth.users set ${set} where id = $1`, [user]);
}

const READS: Record<string, string> = {
  profiles: "select 1 from public.profiles",
  yachts: "select 1 from public.yachts",
  members: "select 1 from public.portal_vessel_members",
  vesselDocuments: "select 1 from public.portal_vessel_documents",
  documents: "select 1 from public.documents",
  maintenance: "select 1 from public.maintenance_records",
  activity: "select 1 from public.activity_log",
  providers: "select 1 from public.service_providers",
  storage: "select 1 from storage.objects",
  leadJobs: "select 1 from public.lead_jobs",
  prospects: "select 1 from public.prospects",
  contentDrafts: "select 1 from public.content_drafts",
  qaReviews: "select 1 from public.qa_reviews",
  fbLeads: "select 1 from public.fb_leads",
  fbMessages: "select 1 from public.fb_lead_messages",
};

async function visible(user: string) {
  await as(user);
  const out: Record<string, number> = {};
  for (const [name, q] of Object.entries(READS)) out[name] = (await rows(q)).length;
  return out;
}

async function helpers(user: string) {
  await as(user);
  return (
    await rows<Record<string, boolean>>(
      `select public.portal_user_is_active() as active, public.portal_is_admin() as admin,
              public.portal_is_vessel_member($1) as member, public.portal_has_vessel_access($1) as access,
              public.portal_is_vessel_owner($1) as owner`,
      [BOAT],
    )
  )[0];
}

/** Rows one write touched. A write refused by row-level security counts as 0. Rolled back. */
async function attempt(q: string, params: unknown[] = []) {
  await db.exec("begin");
  try {
    return (await db.query(q, params)).affectedRows ?? 0;
  } catch (e) {
    if (!/row-level security/.test(String(e))) throw e;
    return 0;
  } finally {
    await db.exec("rollback");
  }
}

async function writes(user: string) {
  await as(user);
  return {
    profileUpdate: await attempt("update public.profiles set full_name = 'x'"),
    yachtInsert: await attempt("insert into public.yachts(user_id, name) values ($1, 'new')", [user]),
    yachtUpdate: await attempt("update public.yachts set name = 'x'"),
    yachtDelete: await attempt("delete from public.yachts"),
    fileInsert: await attempt("insert into storage.objects(bucket_id, name) values ('documents', $1)", [user + "/new.pdf"]),
    fileUpdate: await attempt("update storage.objects set name = name"),
    fileDelete: await attempt("delete from storage.objects"),
    jobInsert: await attempt("insert into public.lead_jobs(created_by) values ($1)", [user]),
    jobUpdate: await attempt("update public.lead_jobs set status = 'done'"),
    jobDelete: await attempt("delete from public.lead_jobs"),
  };
}

const SHARED_INSERTS: Record<string, string> = {
  prospects: "insert into public.prospects(name, source_url, source) values ('n', 'https://example.invalid/new', 's')",
  content_drafts: "insert into public.content_drafts(platform, content) values ('email', 'c')",
  fb_leads: "insert into public.fb_leads(note) values ('n')",
  fb_lead_messages: "insert into public.fb_lead_messages(note) values ('n')",
  qa_reviews: "insert into public.qa_reviews(note) values ('n')",
};

/** [insert, update, delete] on the staff tables. qa_reviews has no write policy. */
async function sharedWrites(user: string) {
  await as(user);
  const out: Record<string, number[]> = {};
  for (const [table, insert] of Object.entries(SHARED_INSERTS)) {
    out[table] = [
      await attempt(insert),
      await attempt(`update public.${table} set id = id`),
      await attempt(`delete from public.${table}`),
    ];
  }
  return out;
}

// Signed-in roles have no write grant on these tables (011). Grant one inside a
// rolled-back transaction so the admin write policies are exercised too.
async function adminWrites(user: string) {
  await as(user);
  await db.exec(`
    begin; reset role;
    grant update, delete on public.portal_vessel_members, public.portal_vessel_documents to authenticated;
    set local role authenticated;
  `);
  try {
    const members = (await db.query("update public.portal_vessel_members set role = role")).affectedRows;
    const documents = (await db.query("delete from public.portal_vessel_documents")).affectedRows;
    return { members, documents };
  } finally {
    await db.exec("rollback");
  }
}

async function catalog() {
  await db.exec("reset role");
  return {
    policies: await rows(
      `select schemaname, tablename, policyname, permissive, roles::text, cmd, qual, with_check
       from pg_policies order by 1, 2, 3`,
    ),
    functions: await rows(
      `select p.proname, p.prosrc, p.prosecdef, p.proconfig::text, p.proacl::text
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname like 'portal\\_%' order by 1`,
    ),
  };
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text, banned_until timestamptz, deleted_at timestamptz,
      raw_app_meta_data jsonb default '{}'::jsonb, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    create schema storage;
    create table storage.objects(id uuid default gen_random_uuid() primary key, bucket_id text, name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable as
      $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
    grant usage on schema auth, public, storage to anon, authenticated, service_role;
    grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
    -- Supabase grants EXECUTE on new public functions to these roles by default.
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `);
  for (const f of [
    "001_initial_schema.sql",
    "002_fix_rls_policies.sql",
    "003_add_engine_hours_and_policy_fixes.sql",
    "004_prospects.sql",
    "005_content_drafts.sql",
  ]) {
    await db.exec(file(`migrations/${f}`));
  }
  // The live database does not have the 002/003 "for all" and admin policies
  // (and the admin ones recurse), so drop them all and start from 010 onwards.
  const old = await rows<{ tablename: string; policyname: string }>(
    "select tablename, policyname from pg_policies where schemaname = 'public' and (policyname like 'Admins %' or policyname like '%access own%' or policyname in ('Users can insert own profile', 'Anyone can view service providers'))",
  );
  for (const p of old) await db.exec(`drop policy "${p.policyname}" on public.${p.tablename}`);
  await db.exec(file("migrations/010_portal_phase1_foundation.sql"));
  await db.exec(file("migrations/011_portal_phase1_grants_hardening.sql"));
  // lead_jobs was made outside these migrations; only what 014 and 016 use.
  await db.exec(`
    create table public.lead_jobs(id uuid default gen_random_uuid() primary key, created_by uuid,
      status text default 'queued', created_at timestamptz default now());
    alter table public.lead_jobs enable row level security;
    grant select, insert, update, delete on public.lead_jobs to authenticated;
  `);
  // Also made outside these migrations; stand-ins with only what the policies need.
  for (const table of ["qa_reviews", "fb_leads", "fb_lead_messages"]) {
    await db.exec(`
      create table public.${table}(id uuid default gen_random_uuid() primary key, note text);
      alter table public.${table} enable row level security;
      grant select, insert, update, delete on public.${table} to authenticated, service_role;
    `);
  }
  await db.exec(`
    create policy "qa_reviews_service_all" on public.qa_reviews for all to service_role using (true) with check (true);
    create policy "qa_reviews_authenticated_select" on public.qa_reviews for select to authenticated using (true);
  `);
  const perf = file("migrations/014_perf_indexes_and_rls_cleanup.sql");
  // 014's guarded block, which creates lead_jobs_operator and the fb_* policies.
  await db.exec(perf.slice(perf.indexOf("do $$"), perf.indexOf("-- public.profiles")));
  // profiles through content_drafts, then portal_vessel_documents onwards.
  await db.exec(perf.slice(perf.indexOf("-- public.profiles"), perf.indexOf("-- public.portal_vessel_documents (")));
  await db.exec(perf.slice(perf.indexOf("-- public.portal_vessel_documents (")));
  await db.exec(file("migrations/015_portal_agreements_owners_only.sql"));
  // Made in the Supabase dashboard, so not in any migration here. Text as live.
  const own = "bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text";
  await db.exec(`
    create policy "Anyone can view providers" on public.service_providers for select to authenticated using (true);
    create policy "documents_select_own" on storage.objects for select to authenticated using (${own});
    create policy "documents_insert_own" on storage.objects for insert to authenticated with check (${own});
    create policy "documents_update_own" on storage.objects for update to authenticated using (${own});
    create policy "documents_delete_own" on storage.objects for delete to authenticated using (${own});
  `);

  for (const user of [OWNER, MEMBER, ADMIN]) {
    await db.query("insert into auth.users(id, email) values ($1, $2)", [user, emailOf(user)]);
  }
  await db.query("update public.profiles set role = 'admin' where id = $1", [ADMIN]);
  await db.query("insert into public.yachts(id, user_id, name) values ($1, $2, 'Example')", [BOAT, OWNER]);
  await db.query("insert into public.portal_vessel_members(yacht_id, profile_id, role) values ($1, $2, 'co_owner')", [BOAT, MEMBER]);
  await db.query(
    "insert into public.portal_vessel_documents(yacht_id, folder, client_visible, title, file_name, storage_path) values ($1, 'listing_agreement', true, 't', 'f.pdf', 'p')",
    [BOAT],
  );
  await db.exec("insert into public.service_providers(name, category) values ('Example', 'insurance')");
  await db.exec(`
    insert into public.prospects(name, source_url, source) values ('n', 'https://example.invalid/1', 's');
    insert into public.content_drafts(platform, content) values ('email', 'c');
    insert into public.qa_reviews(note) values ('n');
    insert into public.fb_leads(note) values ('n');
    insert into public.fb_lead_messages(note) values ('n');
  `);
  for (const user of [OWNER, MEMBER, ADMIN]) {
    await db.query("insert into public.documents(user_id, title, category, file_name, storage_path) values ($1, 't', 'insurance', 'f', 'p')", [user]);
    await db.query("insert into public.maintenance_records(user_id, title, category, service_date) values ($1, 't', 'engine', now())", [user]);
    await db.query("insert into public.activity_log(user_id, action) values ($1, 'a')", [user]);
    await db.query("insert into public.lead_jobs(created_by) values ($1)", [user]);
    await db.query("insert into storage.objects(bucket_id, name) values ('documents', $1)", [user + "/a.pdf"]);
  }
}, 60000);

afterAll(async () => {
  await db?.close();
});

const OWN = { profiles: 1, documents: 1, maintenance: 1, activity: 1, providers: 1, storage: 1, leadJobs: 1, qaReviews: 1 };
const CLIENT = { ...OWN, prospects: 0, contentDrafts: 0, fbLeads: 0, fbMessages: 0 };
const STAFF = { ...OWN, prospects: 1, contentDrafts: 1, fbLeads: 1, fbMessages: 1 };
const NOTHING = Object.fromEntries(Object.keys(READS).map((k) => [k, 0]));
const NO_WRITES = { profileUpdate: 0, yachtInsert: 0, yachtUpdate: 0, yachtDelete: 0, fileInsert: 0, fileUpdate: 0, fileDelete: 0, jobInsert: 0, jobUpdate: 0, jobDelete: 0 };
const NO_SHARED_WRITES = { prospects: [0, 0, 0], content_drafts: [0, 0, 0], fb_leads: [0, 0, 0], fb_lead_messages: [0, 0, 0], qa_reviews: [0, 0, 0] };
const ADMIN_SHARED_WRITES = { prospects: [1, 1, 1], content_drafts: [1, 1, 1], fb_leads: [1, 1, 1], fb_lead_messages: [1, 1, 1], qa_reviews: [0, 0, 0] };
const ALL_FALSE = { active: false, admin: false, member: false, access: false, owner: false };
const FILE_WRITES = { profileUpdate: 1, yachtInsert: 1, fileInsert: 1, fileUpdate: 1, fileDelete: 1, jobInsert: 1, jobUpdate: 1, jobDelete: 1 };

async function expectFullAccess() {
  expect(await visible(OWNER)).toEqual({ ...CLIENT, yachts: 1, members: 0, vesselDocuments: 1 });
  expect(await visible(MEMBER)).toEqual({ ...CLIENT, yachts: 1, members: 1, vesselDocuments: 1 });
  expect(await visible(ADMIN)).toEqual({ ...STAFF, yachts: 0, members: 1, vesselDocuments: 1 });
  expect(await writes(OWNER)).toEqual({ ...FILE_WRITES, yachtUpdate: 1, yachtDelete: 1 });
  expect(await writes(MEMBER)).toEqual({ ...FILE_WRITES, yachtUpdate: 0, yachtDelete: 0 });
  expect(await adminWrites(ADMIN)).toEqual({ members: 1, documents: 1 });
  expect(await sharedWrites(OWNER)).toEqual(NO_SHARED_WRITES);
  expect(await sharedWrites(MEMBER)).toEqual(NO_SHARED_WRITES);
  expect(await sharedWrites(ADMIN)).toEqual(ADMIN_SHARED_WRITES);
}

let before: Awaited<ReturnType<typeof catalog>>;

describe("016 portal immediate revoke", () => {
  it("starts from the live policy set", async () => {
    before = await catalog();
    const names = (before.policies as { tablename: string; policyname: string }[]).map((p) => `${p.tablename}: ${p.policyname}`);
    expect(names.sort()).toEqual([...LIVE_POLICY_NAMES].sort());
    expect(before.policies).toEqual(expect.arrayContaining(SNAPSHOT));
  });

  it("before 016, a banned login's token still reads and writes", async () => {
    await setLogin(OWNER, "banned_until = now() + interval '100 years'");
    expect((await visible(OWNER)).yachts).toBe(1);
    expect((await writes(OWNER)).yachtDelete).toBe(1);
    await setLogin(OWNER, "banned_until = null");
    await setLogin(ADMIN, "banned_until = now() + interval '100 years'");
    expect(await visible(ADMIN)).toMatchObject({ qaReviews: 1, fbLeads: 1, fbMessages: 1 });
    expect(await sharedWrites(ADMIN)).toMatchObject({ fb_leads: [1, 1, 1], fb_lead_messages: [1, 1, 1] });
    await setLogin(ADMIN, "banned_until = null");
  });

  describe("applied twice", () => {
    beforeAll(async () => {
      await db.exec("reset role");
      await db.exec(UP);
      await db.exec(UP);
    });
    beforeEach(async () => {
      await db.exec("reset role");
      await db.exec("update auth.users set banned_until = null, deleted_at = null, raw_app_meta_data = '{}', raw_user_meta_data = '{}'");
    });

    it("active owner, member and admin keep their access", async () => {
      await expectFullAccess();
      expect(await helpers(OWNER)).toEqual({ active: true, admin: false, member: false, access: true, owner: true });
      expect(await helpers(MEMBER)).toEqual({ active: true, admin: false, member: true, access: true, owner: true });
      expect(await helpers(ADMIN)).toEqual({ active: true, admin: true, member: false, access: false, owner: false });
    });

    it.each([
      ["banned", "banned_until = now() + interval '100 years'"],
      ["soft deleted", "deleted_at = now()"],
      ["marked removed", `raw_app_meta_data = '{"portal_access_disabled_at": "2026-12-23T10:00:00Z"}'`],
    ])("a %s login is refused everywhere with the same token", async (_label, change) => {
      for (const user of [OWNER, MEMBER, ADMIN]) await setLogin(user, change);
      for (const user of [OWNER, MEMBER, ADMIN]) {
        expect(await visible(user)).toEqual(NOTHING);
        expect(await helpers(user)).toEqual(ALL_FALSE);
        expect(await writes(user)).toEqual(NO_WRITES);
        expect(await adminWrites(user)).toEqual({ members: 0, documents: 0 });
        expect(await sharedWrites(user)).toEqual(NO_SHARED_WRITES);
      }
    });

    it("a token whose login no longer exists is refused", async () => {
      expect(await helpers(GHOST)).toEqual(ALL_FALSE);
      expect(await visible(GHOST)).toEqual(NOTHING);
    });

    it("an expired ban, a cleared marker or a client-edited marker does not lock anyone out", async () => {
      await setLogin(OWNER, "banned_until = now() - interval '1 minute'");
      await setLogin(MEMBER, `raw_app_meta_data = '{"portal_access_disabled_at": null}'`);
      await setLogin(ADMIN, `raw_user_meta_data = '{"portal_access_disabled_at": "2026-12-23T10:00:00Z"}'`);
      await expectFullAccess();
    });

    it("a signed-in person cannot ask about someone else; service_role can", async () => {
      const ask = async () => (await rows<{ a: boolean }>("select public.portal_user_is_active($1) as a", [OWNER]))[0].a;
      await as(MEMBER);
      expect(await ask()).toBe(false);
      await as(null, "service_role");
      expect(await ask()).toBe(true);
    });

    it("the public key can neither call the check nor read portal rows", async () => {
      await as(null, "anon");
      await expect(db.query("select public.portal_user_is_active()")).rejects.toThrow(/permission denied/);
      await expect(db.query(`select public.portal_user_is_active('${OWNER}')`)).rejects.toThrow(/permission denied/);
      for (const table of ["portal_vessel_members", "portal_vessel_documents"]) {
        await expect(db.query(`select * from public.${table}`)).rejects.toThrow(/permission denied/);
      }
      // Tables with an anon table grant still return no rows.
      for (const table of [
        "public.profiles",
        "public.yachts",
        "public.documents",
        "public.service_providers",
        "public.lead_jobs",
        "public.prospects",
        "public.content_drafts",
        "public.qa_reviews",
        "public.fb_leads",
        "public.fb_lead_messages",
        "storage.objects",
      ]) {
        try {
          expect(await rows(`select * from ${table}`)).toEqual([]);
        } catch (e) {
          expect(String(e)).toMatch(/permission denied/);
        }
      }
    });

    it("every signed-in policy on these tables depends on the login check", async () => {
      const { policies, functions } = await catalog();
      for (const p of policies as { policyname: string; roles: string; qual: string | null; with_check: string | null }[]) {
        if (p.roles === "{service_role}") continue;
        for (const expr of [p.qual, p.with_check]) {
          if (expr !== null) expect([p.policyname, expr]).toEqual([p.policyname, expect.stringMatching(/portal_(user_is_active|is_admin)\(/)]);
        }
      }
      for (const f of functions as { proname: string; prosrc: string }[]) {
        if (f.proname !== "portal_user_is_active") expect(f.prosrc).toContain("portal_user_is_active()");
      }
    });
  });

  it("the rollback, run twice, restores the earlier policies, functions and grants", async () => {
    await db.exec("reset role");
    await db.exec("update auth.users set banned_until = null, deleted_at = null, raw_app_meta_data = '{}', raw_user_meta_data = '{}'");
    await db.exec(DOWN);
    await db.exec(DOWN);
    const after = await catalog();
    expect(after).toEqual(before);
    expect(after.policies).toEqual(expect.arrayContaining(SNAPSHOT));
    await expectFullAccess();
  });

  it("applies and rolls back where the optional outside tables do not exist", async () => {
    await db.exec("reset role");
    await db.exec("drop table public.lead_jobs, public.qa_reviews, public.fb_leads, public.fb_lead_messages");
    await db.exec(UP);
    await db.exec(DOWN);
  });
});
