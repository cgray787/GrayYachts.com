-- The seller "Marketing" page on the client portal: one set of numbers a month.
--
-- portal_marketing_monthly_metrics:  views, saves and inquries per source.
--   An unknown figure is null, never 0. Ad clicks are not views and have no
--   column here. `showings` is kept per source for staff only: the page never
--   reads or adds it up.
-- portal_marketing_monthly_showings: the boat's showings for the month, counted
--   once, plus its asking price and a one-line price change.
-- portal_marketing_monthly_notes:    Connor's update. Clients never see a draft.
--
-- Read by the boat's owners and co-owners and by portal admins. Written only by
-- the Command Center's service role.
-- Needs 015 (portal_is_vessel_owner, portal_is_admin). Follows 017, whose
-- portal_listing_status supplies the asking price when a month has none.
-- Additive. Safe to run twice.
-- Rollback: supabase/rollbacks/018_portal_monthly_marketing.down.sql

begin;

create table if not exists public.portal_marketing_monthly_metrics (
  id uuid primary key default gen_random_uuid(),
  yacht_id uuid not null references public.yachts(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  source text not null check (source in ('boatwizard', 'yachtway', 'fb_marketplace', 'fb_ig_organic', 'meta_ads', 'google_ads', 'grayyachts_site')),
  views integer check (views >= 0),
  saves integer check (saves >= 0),
  inquiries integer check (inquiries >= 0),
  showings integer check (showings >= 0),
  data_origin text not null default 'manual' check (data_origin in ('auto', 'import', 'manual')),
  updated_at timestamptz not null default now(),
  unique (yacht_id, month, source)
);

create table if not exists public.portal_marketing_monthly_showings (
  id uuid primary key default gen_random_uuid(),
  yacht_id uuid not null references public.yachts(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  showings integer not null default 0 check (showings >= 0),
  asking_price_usd integer check (asking_price_usd > 0),
  price_change_note text check (length(price_change_note) <= 200),
  updated_at timestamptz not null default now(),
  unique (yacht_id, month)
);

create table if not exists public.portal_marketing_monthly_notes (
  id uuid primary key default gen_random_uuid(),
  yacht_id uuid not null references public.yachts(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  note text not null check (length(note) <= 1000),
  status text not null default 'draft' check (status in ('draft', 'approved', 'published')),
  approved_at timestamptz,
  published_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (yacht_id, month)
);

alter table public.portal_marketing_monthly_metrics enable row level security;
alter table public.portal_marketing_monthly_showings enable row level security;
alter table public.portal_marketing_monthly_notes enable row level security;
revoke all on public.portal_marketing_monthly_metrics from public, anon, authenticated;
grant select on public.portal_marketing_monthly_metrics to authenticated;
grant all on public.portal_marketing_monthly_metrics to service_role;
revoke all on public.portal_marketing_monthly_showings from public, anon, authenticated;
grant select on public.portal_marketing_monthly_showings to authenticated;
grant all on public.portal_marketing_monthly_showings to service_role;
revoke all on public.portal_marketing_monthly_notes from public, anon, authenticated;
grant select on public.portal_marketing_monthly_notes to authenticated;
grant all on public.portal_marketing_monthly_notes to service_role;

drop policy if exists "Vessel owners read monthly marketing metrics" on public.portal_marketing_monthly_metrics;
create policy "Vessel owners read monthly marketing metrics" on public.portal_marketing_monthly_metrics
  for select to authenticated
  using (public.portal_is_admin() or public.portal_is_vessel_owner(yacht_id));

drop policy if exists "Vessel owners read monthly showings" on public.portal_marketing_monthly_showings;
create policy "Vessel owners read monthly showings" on public.portal_marketing_monthly_showings
  for select to authenticated
  using (public.portal_is_admin() or public.portal_is_vessel_owner(yacht_id));

drop policy if exists "Vessel owners read approved monthly notes" on public.portal_marketing_monthly_notes;
create policy "Vessel owners read approved monthly notes" on public.portal_marketing_monthly_notes
  for select to authenticated
  using (
    public.portal_is_admin()
    or (public.portal_is_vessel_owner(yacht_id) and status in ('approved', 'published'))
  );

commit;
