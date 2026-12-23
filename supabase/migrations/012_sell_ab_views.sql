-- 012_sell_ab_views.sql
-- One row per visitor per day that saw grayyachts.com/sell, tagged with the
-- headline variant they were shown. This is the denominator for the /sell
-- headline A/B test: conversions are valuation_leads rows whose
-- attribution->>'ab_sell_hero' carries the same variant.
--
-- Written by the Worker with the service role only (src/app/api/ab-view).
-- No personal data: no IP, no name, no contact details, no cookie id.
-- Idempotent: safe to paste into the SQL editor more than once.

create table if not exists public.sell_ab_views (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  test text not null check (test in ('sell_hero_1')),
  variant text not null check (variant in ('a', 'b')),
  paid boolean not null default false
);

create index if not exists idx_sell_ab_views_test_created
  on public.sell_ab_views (test, created_at);

-- Service-role only: RLS on with no policies.
alter table public.sell_ab_views enable row level security;

comment on table public.sell_ab_views is
  '/sell headline A/B test views, one per visitor per day. variant: a (Sell Your Yacht) | b (What''s Your Yacht Worth?). paid: arrived with a gclid/gbraid/wbraid/fbclid. Service-role only.';

-- Explicit API privileges: service role only; anon/authenticated get nothing.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sell_ab_views TO service_role;
revoke all on table public.sell_ab_views from anon, authenticated;

NOTIFY pgrst, 'reload schema';

-- Results query (run manually):
-- with v as (select variant, count(*) views from public.sell_ab_views
--             where test = 'sell_hero_1' group by variant),
--      l as (select attribution->>'ab_sell_hero' variant, count(*) leads
--              from public.valuation_leads
--             where attribution ? 'ab_sell_hero' group by 1)
-- select v.variant, v.views, coalesce(l.leads, 0) leads,
--        round(100.0 * coalesce(l.leads, 0) / nullif(v.views, 0), 2) as conv_pct
--   from v left join l using (variant) order by v.variant;
