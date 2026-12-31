-- "Listing Performance" on the client portal's boat page.
--
-- portal_listing_status: one row per boat. Nothing shows until published.
-- portal_listing_stats:  views, saves, clicks and inquries per source. A row
--   covers one day (a daily sync) or a stated period (figures typed in from a
--   site's own report). An unknown figure is null, never 0.
--
-- `source` is a plain key ('boatwizard', 'yachtway', 'meta', 'google'), so a
-- new listing site needs no migration.
--
-- Read by the boat's owners and co-owners (offers are counted here) and by
-- portal admins. Written only by the Command Center's service role.
-- Needs 015 (portal_is_vessel_owner). Additive. Safe to run twice.
-- Rollback: supabase/rollbacks/017_portal_listing_performance.down.sql

begin;

create table if not exists public.portal_listing_status (
  yacht_id uuid primary key references public.yachts(id) on delete cascade,
  published boolean not null default false,
  -- The boat's page on grayyachts.com: /fleet/<slug>.
  listing_slug text check (listing_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(listing_slug) <= 80),
  asking_price_usd integer check (asking_price_usd > 0),
  listed_on date,
  -- The sources to show, in order. One without figures says so.
  sources text[] not null default '{}' check (cardinality(sources) <= 12),
  -- Null means not recorded, and is not shown. 0 is a real zero.
  showings integer check (showings >= 0),
  offers integer check (offers >= 0),
  note text check (length(note) <= 1000),
  note_updated_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.portal_listing_stats (
  id uuid primary key default gen_random_uuid(),
  yacht_id uuid not null references public.yachts(id) on delete cascade,
  source text not null check (source ~ '^[a-z][a-z0-9_]{1,39}$'),
  period_start date not null,
  period_end date not null,
  views integer check (views >= 0),
  saves integer check (saves >= 0),
  clicks integer check (clicks >= 0),
  inquiries integer check (inquiries >= 0),
  origin text not null default 'manual' check (origin in ('manual', 'sync')),
  updated_at timestamptz not null default now(),
  constraint portal_listing_stats_period check (period_end >= period_start and period_end - period_start <= 366),
  constraint portal_listing_stats_has_figure check (num_nonnulls(views, saves, clicks, inquiries) > 0),
  constraint portal_listing_stats_once unique (yacht_id, source, period_start, period_end)
);

alter table public.portal_listing_status enable row level security;
alter table public.portal_listing_stats enable row level security;
revoke all on public.portal_listing_status from public, anon, authenticated;
grant select on public.portal_listing_status to authenticated;
grant all on public.portal_listing_status to service_role;
revoke all on public.portal_listing_stats from public, anon, authenticated;
grant select on public.portal_listing_stats to authenticated;
grant all on public.portal_listing_stats to service_role;

drop policy if exists "Vessel owners read published listing status" on public.portal_listing_status;
create policy "Vessel owners read published listing status" on public.portal_listing_status
  for select to authenticated
  using (public.portal_is_admin() or (published and public.portal_is_vessel_owner(yacht_id)));

drop policy if exists "Vessel owners read published listing stats" on public.portal_listing_stats;
create policy "Vessel owners read published listing stats" on public.portal_listing_stats
  for select to authenticated
  using (
    public.portal_is_admin()
    or (
      public.portal_is_vessel_owner(yacht_id)
      and exists (
        select 1 from public.portal_listing_status s
        where s.yacht_id = portal_listing_stats.yacht_id and s.published
      )
    )
  );

commit;
