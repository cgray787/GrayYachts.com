-- Client Portal Phase 1 foundation: multi-person vessel membership and the
-- four client-safe document folders.
--
-- STRICTLY ADDITIVE. Nothing is dropped, renamed, or altered destructively:
--   * new table public.portal_vessel_members (person -> vessel, role, revoked_at)
--   * new table public.portal_vessel_documents (vessel documents with folder + visibility)
--   * new SELECT policies that widen reads for active vessel members
--   * new helper functions
-- Existing policies on public.yachts and public.documents are left as they are.
-- Legacy jby_* tables are not referenced.
--
-- NOT APPLIED to any database by this change. Applying it is a separate,
-- explicitly approved step.

-- ---------------------------------------------------------------------------
-- 1. Vessel membership: one row per person per vessel. Each person keeps their
--    own login (profiles.id = auth user). Revoking one person (revoked_at) does
--    not affect the others on the same vessel.
-- ---------------------------------------------------------------------------
create table if not exists public.portal_vessel_members (
  id uuid default gen_random_uuid() primary key,
  yacht_id uuid not null references public.yachts(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'owner'
    check (role in ('owner', 'co_owner', 'spouse', 'captain')),
  invited_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint portal_vessel_members_unique_person unique (yacht_id, profile_id)
);

create index if not exists idx_portal_vessel_members_profile
  on public.portal_vessel_members(profile_id) where revoked_at is null;
create index if not exists idx_portal_vessel_members_yacht
  on public.portal_vessel_members(yacht_id) where revoked_at is null;

-- ---------------------------------------------------------------------------
-- 2. Access helpers. SECURITY DEFINER so policies on yachts / documents can
--    consult membership without recursive policy evaluation. They only ever
--    answer for the calling user, auth.uid().
-- ---------------------------------------------------------------------------
create or replace function public.portal_is_vessel_member(p_yacht_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.portal_vessel_members m
    where m.yacht_id = p_yacht_id
      and m.profile_id = (select auth.uid())
      and m.revoked_at is null
  );
$$;

-- Direct owner (existing yachts.user_id) or an active member.
create or replace function public.portal_has_vessel_access(p_yacht_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select (select auth.uid()) is not null and (
    exists (
      select 1 from public.yachts y
      where y.id = p_yacht_id and y.user_id = (select auth.uid())
    )
    or public.portal_is_vessel_member(p_yacht_id)
  );
$$;

create or replace function public.portal_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
  );
$$;

revoke all on function public.portal_is_vessel_member(uuid) from public;
revoke all on function public.portal_has_vessel_access(uuid) from public;
revoke all on function public.portal_is_admin() from public;
grant execute on function public.portal_is_vessel_member(uuid) to authenticated, service_role;
grant execute on function public.portal_has_vessel_access(uuid) to authenticated, service_role;
grant execute on function public.portal_is_admin() to authenticated, service_role;

alter table public.portal_vessel_members enable row level security;

-- A person can see their own active memberships (to learn their role). They can
-- never see, add, change, or revoke memberships: that is broker/admin work.
drop policy if exists "Members can view own active membership" on public.portal_vessel_members;
create policy "Members can view own active membership"
  on public.portal_vessel_members for select
  to authenticated
  using (profile_id = (select auth.uid()) and revoked_at is null);

drop policy if exists "Admins can manage vessel members" on public.portal_vessel_members;
create policy "Admins can manage vessel members"
  on public.portal_vessel_members for all
  to authenticated
  using (public.portal_is_admin())
  with check (public.portal_is_admin());

revoke all on table public.portal_vessel_members from anon;
grant select on table public.portal_vessel_members to authenticated;
grant select, insert, update, delete on table public.portal_vessel_members to service_role;

-- Active members can read the vessel row they are linked to. Read only:
-- members cannot update or delete the vessel.
drop policy if exists "Vessel members can view their vessels" on public.yachts;
create policy "Vessel members can view their vessels"
  on public.yachts for select
  to authenticated
  using (public.portal_is_vessel_member(id));

-- ---------------------------------------------------------------------------
-- 3. Vessel documents with the four client-safe folders.
--    Client-visible folders: listing_agreement, marketing_assets,
--    survey_mechanical, offers_closing.
--    broker_only folder, client_visible = false, any internal_kind
--    (broker_note, comps, admin_link), or a non-active status is never
--    readable by a client, at the database layer.
-- ---------------------------------------------------------------------------
create table if not exists public.portal_vessel_documents (
  id uuid default gen_random_uuid() primary key,
  yacht_id uuid not null references public.yachts(id) on delete cascade,
  folder text not null
    check (folder in ('listing_agreement', 'marketing_assets', 'survey_mechanical', 'offers_closing', 'broker_only')),
  client_visible boolean not null default false,
  internal_kind text
    check (internal_kind is null or internal_kind in ('broker_note', 'comps', 'admin_link', 'internal')),
  title text not null,
  description text,
  file_name text not null,
  file_type text,
  file_size bigint,
  storage_bucket text not null default 'portal-vessel-documents',
  storage_path text not null,
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  source text not null default 'broker_upload'
    check (source in ('broker_upload', 'client_upload', 'graysign')),
  source_ref text,
  status text not null default 'active' check (status in ('active', 'archived')),
  uploaded_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A document can only be client visible when it sits in one of the four
  -- client folders and carries no internal marker.
  constraint portal_vessel_documents_visible_only_in_client_folders check (
    client_visible = false
    or (folder in ('listing_agreement', 'marketing_assets', 'survey_mechanical', 'offers_closing')
        and internal_kind is null)
  ),
  constraint portal_vessel_documents_storage_unique unique (storage_bucket, storage_path)
);

create index if not exists idx_portal_vessel_documents_yacht_folder
  on public.portal_vessel_documents(yacht_id, folder);

-- Idempotent landing spot for GrayYachts Sign completions (Phase 5): the same
-- envelope document can never be filed twice.
create unique index if not exists idx_portal_vessel_documents_graysign_ref
  on public.portal_vessel_documents(source, source_ref)
  where source = 'graysign' and source_ref is not null;

alter table public.portal_vessel_documents enable row level security;

drop policy if exists "Vessel members read client-safe documents" on public.portal_vessel_documents;
create policy "Vessel members read client-safe documents"
  on public.portal_vessel_documents for select
  to authenticated
  using (
    client_visible = true
    and internal_kind is null
    and status = 'active'
    and folder in ('listing_agreement', 'marketing_assets', 'survey_mechanical', 'offers_closing')
    and public.portal_has_vessel_access(yacht_id)
  );

drop policy if exists "Admins can manage vessel documents" on public.portal_vessel_documents;
create policy "Admins can manage vessel documents"
  on public.portal_vessel_documents for all
  to authenticated
  using (public.portal_is_admin())
  with check (public.portal_is_admin());

revoke all on table public.portal_vessel_documents from anon;
grant select on table public.portal_vessel_documents to authenticated;
grant select, insert, update, delete on table public.portal_vessel_documents to service_role;

-- The storage bucket for these files must be PRIVATE. Files are served only by
-- the authenticated portal download route, which checks vessel access and
-- client visibility first and then reads the object server-side. No storage
-- policy granting client reads is created here, so a guessed storage path
-- cannot be downloaded directly. Bucket creation is a separate approved step.
