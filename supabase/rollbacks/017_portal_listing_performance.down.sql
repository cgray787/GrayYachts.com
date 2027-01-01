-- Undoes 017. This deletes the figures and notes typed in for clients.
begin;
drop table if exists public.portal_listing_stats;
drop table if exists public.portal_listing_status;
commit;
