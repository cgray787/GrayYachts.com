-- The seller "Marketing" page on the client portal: one set of numbers a month.
--
-- portal_marketing_monthly_metrics:  views, saves and inquries per source.
--   An unknown figure is null, never 0. Ad clicks are not views and have no
--   column here. `showings` is kept per source for staff only: the page never
--   reads or adds it up.
-- portal_marketing_showings_log:     one row per showing, with its date and an
--   optional staff-only note. Service role only: clients and signed-in admins
--   have no grant and no policy on it, so the note cannot be read through the API.
-- portal_marketing_monthly_showing_counts (view): showings per boat and month,
--   counted from the log. It is how owners read the log: boat, month and count,
--   nothing else. A month with no dated showing has no row here.
-- portal_marketing_monthly_showings: the boat's asking price and a one-line price
--   change for the month, and showings_checked: staff looked at that month's
--   showings. Checked with no dated showing means 0. Not checked means not
--   recorded yet, and the page leaves it blank. There is no typed-in count.
-- portal_marketing_monthly_notes:    Connor's update. Clients never see a draft.
--
-- All but the log are read by the boat's owners and co-owners and by portal
-- admins. Written only by the Command Center's service role.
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
  showings_checked boolean not null default false,
  asking_price_usd integer check (asking_price_usd > 0),
  price_change_note text check (length(price_change_note) <= 200),
  updated_at timestamptz not null default now(),
  unique (yacht_id, month)
);

create table if not exists public.portal_marketing_showings_log (
  id uuid primary key default gen_random_uuid(),
  yacht_id uuid not null references public.yachts(id) on delete cascade,
  shown_on date not null,
  staff_note text check (length(staff_note) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists portal_marketing_showings_log_yacht_shown_on_idx
  on public.portal_marketing_showings_log (yacht_id, shown_on);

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
alter table public.portal_marketing_showings_log enable row level security;
alter table public.portal_marketing_monthly_notes enable row level security;
revoke all on public.portal_marketing_monthly_metrics from public, anon, authenticated;
grant select on public.portal_marketing_monthly_metrics to authenticated;
grant all on public.portal_marketing_monthly_metrics to service_role;
revoke all on public.portal_marketing_monthly_showings from public, anon, authenticated;
grant select on public.portal_marketing_monthly_showings to authenticated;
grant all on public.portal_marketing_monthly_showings to service_role;
-- No grant to authenticated and no policy, on purpose: see the view below.
revoke all on public.portal_marketing_showings_log from public, anon, authenticated;
grant all on public.portal_marketing_showings_log to service_role;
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

-- Runs with its owner's rights (security_invoker = false), because the reader has
-- none on the log. So row level security does not apply here and the where clause
-- is the only guard: keep it, and never add the note or a showing's date.
-- security_barrier stops a reader's own filter from running on rows it hides.
create or replace view public.portal_marketing_monthly_showing_counts
  with (security_invoker = false, security_barrier = true) as
  select yacht_id, date_trunc('month', shown_on::timestamp)::date as month, count(*)::integer as showings
  from public.portal_marketing_showings_log
  where public.portal_is_admin() or public.portal_is_vessel_owner(yacht_id)
  group by 1, 2;

-- The service role is not a boat's owner, so it would always get an empty list
-- here. It is refused instead, and counts from the log.
revoke all on public.portal_marketing_monthly_showing_counts from public, anon, authenticated, service_role;
grant select on public.portal_marketing_monthly_showing_counts to authenticated;

commit;
