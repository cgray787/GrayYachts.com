-- Supabase security hardening (Pack 1, non-destructive):
-- 1. Revoke default anon/authenticated grants on 8 service-only public tables
--    (managed outside GrayYachts.com/supabase/migrations) while preserving
--    full service_role privileges.
-- 2. Pin explicit search_path on the 5 functions flagged with mutable search_path.
-- 3. Enable RLS on the 3 yacht.* tables with RLS disabled (preserving yacht_sync
--    owner and service_role access; anon/authenticated have no grants on yacht.*).

do $$
declare
  tbl text;
  fn text;
  ytbl text;
  op_revoke constant text := 'REVOKE ALL';
  op_grant constant text := 'GRANT SELECT, INSERT, UPDATE, DELETE';
  on_tbl constant text := ' ON TABLE ';
begin
  -- 1. Revoke default anon/authenticated grants on 8 service-only public tables
  foreach tbl in array array[
    'public.fb_crm_sync_state',
    'public.fb_lead_field_log',
    'public.fb_listing_price_history',
    'public.fb_listing_stats',
    'public.fb_warmup_log',
    'public.lead_close_events',
    'public.lead_document_events',
    'public.lead_documents'
  ] loop
    if to_regclass(tbl) is not null then
      execute op_revoke || on_tbl || tbl || ' FROM anon, authenticated';
      execute op_grant || on_tbl || tbl || ' TO service_role';
    end if;
  end loop;

  -- 2. Pin explicit search_path on 5 mutable functions
  if to_regprocedure('public.gy_inventory_touch_updated_at()') is not null then
    execute 'alter function public.gy_inventory_touch_updated_at() set search_path = public';
  end if;

  foreach fn in array array[
    'graysign.audit_append_only()',
    'graysign.content_guard()',
    'graysign.envelope_guard()',
    'graysign.envelope_sender_guard()'
  ] loop
    if to_regprocedure(fn) is not null then
      execute format('alter function %s set search_path = graysign, public', fn);
    end if;
  end loop;

  -- 3. Enable RLS on the 3 yacht.* tables (preserve yacht_sync & service_role access)
  foreach ytbl in array array['documents', 'document_versions', 'record_versions'] loop
    if to_regclass('yacht.' || ytbl) is not null then
      if exists (select 1 from pg_roles where rolname = 'yacht_sync') then
        execute format('drop policy if exists "yacht_sync_%s_all" on yacht.%I', ytbl, ytbl);
        execute format(
          'create policy "yacht_sync_%s_all" on yacht.%I for all to yacht_sync using (true) with check (true)',
          ytbl, ytbl
        );
      end if;
      execute format('alter table yacht.%I enable row level security', ytbl);
    end if;
  end loop;
end
$$;
