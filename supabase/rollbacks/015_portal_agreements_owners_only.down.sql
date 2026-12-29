-- Undoes 015: puts back the 014 read policy, so everyone linked to a vessel can
-- read its signed agreements and offers again. The site's own check still hides them.
-- If claude-os's portal_profile_builds policy uses portal_is_vessel_owner, roll
-- that migration back first: the last statement stops while anything needs it.

begin;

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

drop function if exists public.portal_is_vessel_owner(uuid);

commit;
