-- Performance indexes, admin profile provisioning, and RLS performance cleanup (Packs 3 & 4):
-- 1. Add targeted indexes for yacht.research_models and public.lead_jobs polling.
-- 2. Provision Connor Gray's admin public.profiles row for existing auth.users account.
-- 3. Clear all 20 auth_rls_initplan warnings (wrap auth.uid()/auth.jwt() in SELECT)
--    and all 67 multiple_permissive_policies warnings without loosening any access control.

-- ============================================================================
-- 1. Performance indexes (Pack 3) & external-schema RLS cleanup (guarded)
-- ============================================================================
do $$
begin
  if to_regclass('yacht.research_models') is not null then
    execute $idx$
      create index if not exists research_models_last_attempt_at_idx
        on yacht.research_models (last_attempt_at desc)
        where last_attempt_at is not null
    $idx$;
    execute $idx$
      create index if not exists research_models_queue_claim_idx
        on yacht.research_models (discovered_at, brand_slug, model_slug)
        where status in ('queued', 'needs_review', 'researching')
          and coalesce(payload->>'review_reason', '') <> 'model_identity_missing'
    $idx$;
  end if;

  if to_regclass('public.lead_jobs') is not null then
    execute $idx$
      create index if not exists lead_jobs_queued_created_at_idx
        on public.lead_jobs (created_at asc)
        where status = 'queued'
    $idx$;
    execute 'drop policy if exists "lead_jobs_operator" on public.lead_jobs';
    execute $pol$
      create policy "lead_jobs_operator" on public.lead_jobs
        for all to authenticated
        using (created_by = (select auth.uid()))
        with check (created_by = (select auth.uid()))
    $pol$;
  end if;

  if to_regclass('public.fb_leads') is not null then
    execute 'drop policy if exists "fb_leads_admin_all" on public.fb_leads';
    execute $pol$
      create policy "fb_leads_admin_all" on public.fb_leads
        for all to authenticated
        using ((((select auth.jwt()) ->> 'email') = 'connorgray41@gmail.com'))
        with check ((((select auth.jwt()) ->> 'email') = 'connorgray41@gmail.com'))
    $pol$;
  end if;

  if to_regclass('public.fb_lead_messages') is not null then
    execute 'drop policy if exists "fb_lead_messages_admin_all" on public.fb_lead_messages';
    execute $pol$
      create policy "fb_lead_messages_admin_all" on public.fb_lead_messages
        for all to authenticated
        using ((((select auth.jwt()) ->> 'email') = 'connorgray41@gmail.com'))
        with check ((((select auth.jwt()) ->> 'email') = 'connorgray41@gmail.com'))
    $pol$;
  end if;

  if to_regclass('public.routine_state') is not null then
    execute 'drop policy if exists "Service role can manage routine_state" on public.routine_state';
    execute $pol$
      create policy "Service role can manage routine_state" on public.routine_state
        for all to service_role
        using (true)
        with check (true)
    $pol$;
  end if;

  if to_regclass('public.newsletter_runs') is not null then
    execute 'drop policy if exists "Admin full access to newsletter_runs" on public.newsletter_runs';
    execute $pol$
      create policy "Admin full access to newsletter_runs" on public.newsletter_runs
        for all to authenticated
        using (
          (select auth.uid()) in (
            select p.id from public.profiles p where p.role = 'admin'
          )
        )
        with check (
          (select auth.uid()) in (
            select p.id from public.profiles p where p.role = 'admin'
          )
        )
    $pol$;
    execute 'drop policy if exists "Service role can manage newsletter_runs" on public.newsletter_runs';
    execute $pol$
      create policy "Service role can manage newsletter_runs" on public.newsletter_runs
        for all to service_role
        using (true)
        with check (true)
    $pol$;
  end if;

  if to_regclass('public.newsletter_topic_queue') is not null then
    execute 'drop policy if exists "Admin full access to topic queue" on public.newsletter_topic_queue';
    execute $pol$
      create policy "Admin full access to topic queue" on public.newsletter_topic_queue
        for all to authenticated
        using (
          (select auth.uid()) in (
            select p.id from public.profiles p where p.role = 'admin'
          )
        )
        with check (
          (select auth.uid()) in (
            select p.id from public.profiles p where p.role = 'admin'
          )
        )
    $pol$;
    execute 'drop policy if exists "Service role can manage topic queue" on public.newsletter_topic_queue';
    execute $pol$
      create policy "Service role can manage topic queue" on public.newsletter_topic_queue
        for all to service_role
        using (true)
        with check (true)
    $pol$;
  end if;
end
$$;

-- ============================================================================
-- 2. Provision Connor Gray's admin public.profiles row (Pack 4)
-- ============================================================================
insert into public.profiles (id, full_name, email, role)
select id, 'Connor Gray', email, 'admin'
from auth.users
where id = '081308d7-10ce-4927-b445-c9c8e54c6ba5'
  and email = 'connorgray41@gmail.com'
on conflict (id) do update
  set role = 'admin',
      full_name = coalesce(nullif(public.profiles.full_name, ''), excluded.full_name),
      email = coalesce(public.profiles.email, excluded.email),
      updated_at = now();

-- ============================================================================
-- 3. RLS performance pass on core GrayYachts.com tables
-- ============================================================================

-- public.profiles
drop policy if exists "Users can view own profile" on public.profiles;
create policy "Users can view own profile" on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "Users can update own profile" on public.profiles;
create policy "Users can update own profile" on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- public.yachts (consolidate SELECT policies + initplan wrap)
drop policy if exists "Users can view own yachts" on public.yachts;
drop policy if exists "Vessel members can view their vessels" on public.yachts;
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

-- public.activity_log
drop policy if exists "Users can view own activity" on public.activity_log;
create policy "Users can view own activity" on public.activity_log
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- public.documents (kept; still queried by portal/dashboard/page.tsx:207)
drop policy if exists "Users can view own documents" on public.documents;
create policy "Users can view own documents" on public.documents
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- public.maintenance_records
drop policy if exists "Users can view own maintenance" on public.maintenance_records;
create policy "Users can view own maintenance" on public.maintenance_records
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- public.prospects
drop policy if exists "Admin full access to prospects" on public.prospects;
create policy "Admin full access to prospects" on public.prospects
  for all to authenticated
  using (
    exists (
      select 1
      from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.role = 'admin'
    )
  )
  with check (
    exists (
      select 1
      from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.role = 'admin'
    )
  );

-- public.content_drafts
drop policy if exists "Admin full access to content_drafts" on public.content_drafts;
create policy "Admin full access to content_drafts" on public.content_drafts
  for all to authenticated
  using (
    exists (
      select 1
      from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.role = 'admin'
    )
  )
  with check (
    exists (
      select 1
      from public.profiles
      where profiles.id = (select auth.uid())
        and profiles.role = 'admin'
    )
  );

-- public.portal_vessel_documents (split admin write policies + single consolidated SELECT)
drop policy if exists "Admins can manage vessel documents" on public.portal_vessel_documents;
drop policy if exists "Vessel members read client-safe documents" on public.portal_vessel_documents;
drop policy if exists "Admins and vessel members can view vessel documents" on public.portal_vessel_documents;
create policy "Admins and vessel members can view vessel documents" on public.portal_vessel_documents
  for select to authenticated
  using (
    public.portal_is_admin()
    or (
      client_visible = true
      and internal_kind is null
      and status = 'active'
      and folder in ('listing_agreement', 'marketing_assets', 'survey_mechanical', 'offers_closing')
      and public.portal_has_vessel_access(yacht_id)
    )
  );

drop policy if exists "Admins can insert vessel documents" on public.portal_vessel_documents;
create policy "Admins can insert vessel documents" on public.portal_vessel_documents
  for insert to authenticated
  with check (public.portal_is_admin());

drop policy if exists "Admins can update vessel documents" on public.portal_vessel_documents;
create policy "Admins can update vessel documents" on public.portal_vessel_documents
  for update to authenticated
  using (public.portal_is_admin())
  with check (public.portal_is_admin());

drop policy if exists "Admins can delete vessel documents" on public.portal_vessel_documents;
create policy "Admins can delete vessel documents" on public.portal_vessel_documents
  for delete to authenticated
  using (public.portal_is_admin());

-- public.portal_vessel_members (split admin write policies + single consolidated SELECT)
drop policy if exists "Admins can manage vessel members" on public.portal_vessel_members;
drop policy if exists "Members can view own active membership" on public.portal_vessel_members;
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

drop policy if exists "Admins can insert vessel members" on public.portal_vessel_members;
create policy "Admins can insert vessel members" on public.portal_vessel_members
  for insert to authenticated
  with check (public.portal_is_admin());

drop policy if exists "Admins can update vessel members" on public.portal_vessel_members;
create policy "Admins can update vessel members" on public.portal_vessel_members
  for update to authenticated
  using (public.portal_is_admin())
  with check (public.portal_is_admin());

drop policy if exists "Admins can delete vessel members" on public.portal_vessel_members;
create policy "Admins can delete vessel members" on public.portal_vessel_members
  for delete to authenticated
  with check (public.portal_is_admin());
