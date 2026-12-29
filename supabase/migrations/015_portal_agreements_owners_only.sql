-- Signed agreements and the Offers & Closing folder in the portal are for a
-- vessel's owners and co-owners only.
-- Before this, anyone linked to the vessel (spouse, captain) could read the
-- document row straight from the API, without going through the site.
--
-- Owner-only = filed by GrayYachts Sign (source), or in the Listing Agreement
-- or Offers & Closing folder. The same rule is in src/lib/portal/access.ts
-- (OWNER_ONLY_FOLDERS).
-- Additive to 010 and 014. Staff access does not change. Safe to run twice.
-- Rollback: supabase/rollbacks/015_portal_agreements_owners_only.down.sql

begin;

-- Answers only for the calling user. A missing or unknown role is not an owner.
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
revoke all on function public.portal_is_vessel_owner(uuid) from public, anon;
grant execute on function public.portal_is_vessel_owner(uuid) to authenticated, service_role;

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
      and case
        when source = 'graysign' or folder in ('listing_agreement', 'offers_closing') then public.portal_is_vessel_owner(yacht_id)
        else public.portal_has_vessel_access(yacht_id)
      end
    )
  );

commit;
