-- Undoes 018. This deletes the monthly figures, prices and notes entered for clients.
begin;
drop table if exists public.portal_marketing_monthly_notes;
drop table if exists public.portal_marketing_monthly_showings;
drop table if exists public.portal_marketing_monthly_metrics;
commit;
