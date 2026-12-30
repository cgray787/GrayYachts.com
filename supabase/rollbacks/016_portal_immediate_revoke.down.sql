-- Undoes 016: puts back the 010/015 helpers and the earlier policies. A removed
-- login's unexpired token can read and write through the database APIs again.
-- Safe to run twice.
-- Anything added later that calls portal_user_is_active must be rolled back
-- first: the last statement stops while a policy needs it.

begin;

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

create or replace function public.portal_is_vessel_owner(p_yacht_id uuid)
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
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
  );
$$;

drop policy if exists "Users can view own profile" on public.profiles;
create policy "Users can view own profile" on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "Users can update own profile" on public.profiles;
create policy "Users can update own profile" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

drop policy if exists "Users and vessel members can view yachts" on public.yachts;
create policy "Users and vessel members can view yachts" on public.yachts
  for select to authenticated
  using ((select auth.uid()) = user_id or public.portal_is_vessel_member(id));

drop policy if exists "Users can insert own yachts" on public.yachts;
create policy "Users can insert own yachts" on public.yachts
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update own yachts" on public.yachts;
create policy "Users can update own yachts" on public.yachts
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete own yachts" on public.yachts;
create policy "Users can delete own yachts" on public.yachts
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can view own activity" on public.activity_log;
create policy "Users can view own activity" on public.activity_log
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can view own documents" on public.documents;
create policy "Users can view own documents" on public.documents
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can view own maintenance" on public.maintenance_records;
create policy "Users can view own maintenance" on public.maintenance_records
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Anyone can view providers" on public.service_providers;
create policy "Anyone can view providers" on public.service_providers
  for select to authenticated
  using (true);

drop policy if exists "Admins and members can view vessel memberships" on public.portal_vessel_members;
create policy "Admins and members can view vessel memberships" on public.portal_vessel_members
  for select to authenticated
  using (
    public.portal_is_admin()
    or (
      profile_id = (select auth.uid())
      and revoked_at is null
    )
  );

do $$
begin
  if to_regclass('public.lead_jobs') is not null then
    execute 'drop policy if exists "lead_jobs_operator" on public.lead_jobs';
    execute $pol$
      create policy "lead_jobs_operator" on public.lead_jobs
        for all to authenticated
        using (created_by = (select auth.uid()))
        with check (created_by = (select auth.uid()))
    $pol$;
  end if;
end $$;

drop policy if exists "documents_select_own" on storage.objects;
create policy "documents_select_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "documents_insert_own" on storage.objects;
create policy "documents_insert_own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "documents_update_own" on storage.objects;
create policy "documents_update_own" on storage.objects
  for update to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "documents_delete_own" on storage.objects;
create policy "documents_delete_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] = auth.uid()::text);

drop function if exists public.portal_user_is_active(uuid);

commit;
