-- Client Portal Phase 1 grants hardening:
-- Supabase's default privileges on `public` grant ALL on new tables/functions to
-- `anon` and `authenticated`. Migration 010 revoked table grants from `anon`
-- and function grants from `public`, leaving `authenticated` with default
-- INSERT/UPDATE/DELETE grants on the two new portal tables and `anon` with
-- default EXECUTE on the three SECURITY DEFINER helper functions.
--
-- STRICTLY NON-DESTRUCTIVE. Zero drops, zero schema/data changes, zero jby_*
-- changes. Preserves `service_role` full privileges and all existing RLS policies.

revoke all on table public.portal_vessel_members from anon, authenticated;
revoke all on table public.portal_vessel_documents from anon, authenticated;

grant select on table public.portal_vessel_members to authenticated;
grant select on table public.portal_vessel_documents to authenticated;

grant select, insert, update, delete on table public.portal_vessel_members to service_role;
grant select, insert, update, delete on table public.portal_vessel_documents to service_role;

revoke all on function public.portal_is_vessel_member(uuid) from public, anon;
revoke all on function public.portal_has_vessel_access(uuid) from public, anon;
revoke all on function public.portal_is_admin() from public, anon;

grant execute on function public.portal_is_vessel_member(uuid) to authenticated, service_role;
grant execute on function public.portal_has_vessel_access(uuid) to authenticated, service_role;
grant execute on function public.portal_is_admin() to authenticated, service_role;
