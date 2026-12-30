-- PR375-01: Remove Access takes effect in the database at once.
--
-- Remove Access bans the login (auth.users.banned_until) and writes
-- app_metadata.portal_access_disabled_at. The site refuses that person on the
-- next request, but an access token issued earlier is still accepted by the
-- database and Storage APIs until it expires, and until now no policy looked at
-- the ban. Every portal policy and access helper now also asks whether the
-- caller's login is still active.
--
-- The marker is read from raw_app_meta_data only: Remove Access writes it there,
-- and raw_user_meta_data can be edited by the client. A ban lifted by hand with
-- the marker left behind stays locked out until the marker is cleared too.
--
-- Changes access rules only: no table or row changes. Safe to run twice.
-- NOT APPLIED by this change. Applying it is a separate, approved step.
-- Rollback: supabase/rollbacks/016_portal_immediate_revoke.down.sql

begin;

-- ---------------------------------------------------------------------------
-- 1. Is this login still allowed in? A signed-in caller can only ask about
--    themselves; any other id answers false. Callers with no user in the token
--    (service_role) may ask about anyone.
-- ---------------------------------------------------------------------------
create or replace function public.portal_user_is_active(p_uid uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users u
    where u.id = p_uid
      and (p_uid = (select auth.uid()) or (select auth.uid()) is null)
      and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= now())
      and (u.raw_app_meta_data ->> 'portal_access_disabled_at') is null
  );
$$;
revoke all on function public.portal_user_is_active(uuid) from public, anon;
grant execute on function public.portal_user_is_active(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Access helpers: same rules as 010 and 015, plus an active login.
-- ---------------------------------------------------------------------------
create or replace function public.portal_is_vessel_member(p_yacht_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.portal_user_is_active() and exists (
    select 1
    from public.portal_vessel_members m
    where m.yacht_id = p_yacht_id
      and m.profile_id = (select auth.uid())
      and m.revoked_at is null
  );
$$;

create or replace function public.portal_has_vessel_access(p_yacht_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select (select auth.uid()) is not null and public.portal_user_is_active() and (
    exists (
      select 1 from public.yachts y
      where y.id = p_yacht_id and y.user_id = (select auth.uid())
    )
    or public.portal_is_vessel_member(p_yacht_id)
  );
$$;

create or replace function public.portal_is_vessel_owner(p_yacht_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select (select auth.uid()) is not null and public.portal_user_is_active() and (
    exists (
      select 1 from public.yachts y
      where y.id = p_yacht_id and y.user_id = (select auth.uid())
    )
    or exists (
      select 1 from public.portal_vessel_members m
      where m.yacht_id = p_yacht_id
        and m.profile_id = (select auth.uid())
        and m.revoked_at is null
        and m.role in ('owner', 'co_owner')
    )
  );
$$;

create or replace function public.portal_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select public.portal_user_is_active() and exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
  );
$$;

-- ---------------------------------------------------------------------------
-- 3. Policies that check auth.uid() (or nothing) directly. The other
--    portal_vessel_* policies go through the helpers above.
-- ---------------------------------------------------------------------------

-- public.profiles
drop policy if exists "Users can view own profile" on public.profiles;
create policy "Users can view own profile" on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id and (select public.portal_user_is_active()));

drop policy if exists "Users can update own profile" on public.profiles;
create policy "Users can update own profile" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id and (select public.portal_user_is_active()))
  with check ((select auth.uid()) = id and (select public.portal_user_is_active()));

-- public.yachts
drop policy if exists "Users and vessel members can view yachts" on public.yachts;
create policy "Users and vessel members can view yachts" on public.yachts
  for select to authenticated
  using (
    (select public.portal_user_is_active())
    and ((select auth.uid()) = user_id or public.portal_is_vessel_member(id))
  );

drop policy if exists "Users can insert own yachts" on public.yachts;
create policy "Users can insert own yachts" on public.yachts
  for insert to authenticated
  with check ((select auth.uid()) = user_id and (select public.portal_user_is_active()));

drop policy if exists "Users can update own yachts" on public.yachts;
create policy "Users can update own yachts" on public.yachts
  for update to authenticated
  using ((select auth.uid()) = user_id and (select public.portal_user_is_active()))
  with check ((select auth.uid()) = user_id and (select public.portal_user_is_active()));

drop policy if exists "Users can delete own yachts" on public.yachts;
create policy "Users can delete own yachts" on public.yachts
  for delete to authenticated
  using ((select auth.uid()) = user_id and (select public.portal_user_is_active()));

-- public.activity_log, documents, maintenance_records
drop policy if exists "Users can view own activity" on public.activity_log;
create policy "Users can view own activity" on public.activity_log
  for select to authenticated
  using ((select auth.uid()) = user_id and (select public.portal_user_is_active()));

drop policy if exists "Users can view own documents" on public.documents;
create policy "Users can view own documents" on public.documents
  for select to authenticated
  using ((select auth.uid()) = user_id and (select public.portal_user_is_active()));

drop policy if exists "Users can view own maintenance" on public.maintenance_records;
create policy "Users can view own maintenance" on public.maintenance_records
  for select to authenticated
  using ((select auth.uid()) = user_id and (select public.portal_user_is_active()));

-- public.service_providers: any active login.
drop policy if exists "Anyone can view providers" on public.service_providers;
create policy "Anyone can view providers" on public.service_providers
  for select to authenticated
  using ((select public.portal_user_is_active()));

-- public.portal_vessel_members
drop policy if exists "Admins and members can view vessel memberships" on public.portal_vessel_members;
create policy "Admins and members can view vessel memberships" on public.portal_vessel_members
  for select to authenticated
  using (
    public.portal_is_admin()
    or (
      profile_id = (select auth.uid())
      and revoked_at is null
      and (select public.portal_user_is_active())
    )
  );

-- public.lead_jobs: made outside these migrations, so only where it exists.
do $$
begin
  if to_regclass('public.lead_jobs') is not null then
    execute 'drop policy if exists "lead_jobs_operator" on public.lead_jobs';
    execute $pol$
      create policy "lead_jobs_operator" on public.lead_jobs
        for all to authenticated
        using (created_by = (select auth.uid()) and (select public.portal_user_is_active()))
        with check (created_by = (select auth.uid()) and (select public.portal_user_is_active()))
    $pol$;
  end if;
end $$;

-- public.prospects, content_drafts: the profile role alone is not enough. The
-- profiles lookup is already filtered by its own policy above; the direct check
-- keeps these closed if that policy changes.
drop policy if exists "Admin full access to prospects" on public.prospects;
create policy "Admin full access to prospects" on public.prospects
  for all to authenticated
  using (
    (select public.portal_user_is_active())
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid()) and profiles.role = 'admin'
    )
  )
  with check (
    (select public.portal_user_is_active())
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid()) and profiles.role = 'admin'
    )
  );

drop policy if exists "Admin full access to content_drafts" on public.content_drafts;
create policy "Admin full access to content_drafts" on public.content_drafts
  for all to authenticated
  using (
    (select public.portal_user_is_active())
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid()) and profiles.role = 'admin'
    )
  )
  with check (
    (select public.portal_user_is_active())
    and exists (
      select 1 from public.profiles
      where profiles.id = (select auth.uid()) and profiles.role = 'admin'
    )
  );

-- public.qa_reviews, fb_leads, fb_lead_messages: made outside these migrations,
-- so only where they exist. The fb_* policies trust the email in the token.
do $$
begin
  if to_regclass('public.qa_reviews') is not null then
    execute 'drop policy if exists "qa_reviews_authenticated_select" on public.qa_reviews';
    execute $pol$
      create policy "qa_reviews_authenticated_select" on public.qa_reviews
        for select to authenticated
        using ((select public.portal_user_is_active()))
    $pol$;
  end if;

  if to_regclass('public.fb_leads') is not null then
    execute 'drop policy if exists "fb_leads_admin_all" on public.fb_leads';
    execute $pol$
      create policy "fb_leads_admin_all" on public.fb_leads
        for all to authenticated
        using (
          (select public.portal_user_is_active())
          and ((select auth.jwt()) ->> 'email') = 'connorgray41@gmail.com'
        )
        with check (
          (select public.portal_user_is_active())
          and ((select auth.jwt()) ->> 'email') = 'connorgray41@gmail.com'
        )
    $pol$;
  end if;

  if to_regclass('public.fb_lead_messages') is not null then
    execute 'drop policy if exists "fb_lead_messages_admin_all" on public.fb_lead_messages';
    execute $pol$
      create policy "fb_lead_messages_admin_all" on public.fb_lead_messages
        for all to authenticated
        using (
          (select public.portal_user_is_active())
          and ((select auth.jwt()) ->> 'email') = 'connorgray41@gmail.com'
        )
        with check (
          (select public.portal_user_is_active())
          and ((select auth.jwt()) ->> 'email') = 'connorgray41@gmail.com'
        )
    $pol$;
  end if;
end $$;

-- storage.objects: own folder in the documents bucket. portal-vessel-documents
-- has no client policies; the site reads it server-side.
drop policy if exists "documents_select_own" on storage.objects;
create policy "documents_select_own" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.portal_user_is_active())
  );

drop policy if exists "documents_insert_own" on storage.objects;
create policy "documents_insert_own" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.portal_user_is_active())
  );

drop policy if exists "documents_update_own" on storage.objects;
create policy "documents_update_own" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.portal_user_is_active())
  );

drop policy if exists "documents_delete_own" on storage.objects;
create policy "documents_delete_own" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.portal_user_is_active())
  );

commit;
