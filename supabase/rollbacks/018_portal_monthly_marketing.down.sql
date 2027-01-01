-- Undoes 018. This deletes the monthly figures, dated showings, prices and notes entered for clients.
begin;
-- The view first: it reads the log.
drop view if exists public.portal_marketing_monthly_showing_counts;
drop table if exists public.portal_marketing_showings_log;
drop table if exists public.portal_marketing_monthly_notes;
drop table if exists public.portal_marketing_monthly_showings;
drop table if exists public.portal_marketing_monthly_metrics;
commit;
