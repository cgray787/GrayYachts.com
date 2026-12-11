-- 009_booked_calls.sql
-- One row per 30 minute phone call booked at grayyachts.com/book. The call
-- itself lives on Connor's iCloud calendar (the CalDAV event is the source of
-- truth for whether it exists); this table is the readable record of who
-- booked, what they want and which event it became.
--
-- Written by the Worker with the service role only (src/lib/booking/store.ts),
-- after the calendar event is created. A failed insert is logged and does not
-- fail the booking, so a missing row here does not mean a missing call.
-- Idempotent: safe to paste into the SQL editor more than once.

create table if not exists public.booked_calls (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  slot_start timestamptz not null,
  name text not null,
  phone text not null,
  email text not null,
  boat text not null,
  location text not null,
  intent text not null check (intent in ('selling', 'buying')),
  calendar_event_uid text not null,
  source text not null default 'grayyachts_book'
);

create index if not exists idx_booked_calls_slot_start
  on public.booked_calls (slot_start);

-- Service-role only, same as valuation_lead_messages: RLS on with no policies.
alter table public.booked_calls enable row level security;

comment on table public.booked_calls is
  'Phone calls booked at grayyachts.com/book. intent: selling | buying. source: grayyachts_book. calendar_event_uid is the UID of the iCloud CalDAV VEVENT for the call. Service-role only.';
comment on column public.booked_calls.slot_start is
  'Start of the 30 minute call as an instant; the visitor chose it in Pacific wall-clock time.';
comment on column public.booked_calls.created_at is
  'When the booking was taken, not when the call happens.';

-- Explicit API privileges: service role only; anon/authenticated get nothing.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.booked_calls TO service_role;
-- Strip any default privileges Supabase hands anon/authenticated on new tables.
-- Idempotent: revoking privileges a role does not hold is a no-op.
revoke all on table public.booked_calls from anon, authenticated;

NOTIFY pgrst, 'reload schema';

-- Verification (run manually after applying). "create table if not exists"
-- silently keeps a pre-existing table of the same name, so confirm the shape:
--
-- -- Constraints: expect 1 p (id) and 1 c (intent). Postgres 18+ also lists
-- -- contype n (NOT NULL) rows; ignore those.
-- select conname, contype, pg_get_constraintdef(oid) as def
--   from pg_constraint
--  where conrelid = 'public.booked_calls'::regclass
--  order by contype, conname;
--
-- -- Index: expect "... USING btree (slot_start)".
-- select indexname, indexdef
--   from pg_indexes
--  where schemaname = 'public'
--    and tablename = 'booked_calls';
--
-- -- Columns: expect 11, matching the create table above.
-- select column_name, data_type, is_nullable, column_default
--   from information_schema.columns
--  where table_schema = 'public' and table_name = 'booked_calls'
--  order by ordinal_position;
--
-- -- RLS on, and only service_role holds privileges: expect relrowsecurity = t,
-- -- and grantee rows for service_role and the owner (postgres) only; no anon,
-- -- no authenticated.
-- select relrowsecurity from pg_class
--  where oid = 'public.booked_calls'::regclass;
-- select grantee, string_agg(privilege_type, ', ' order by privilege_type)
--   from information_schema.role_table_grants
--  where table_schema = 'public' and table_name = 'booked_calls'
--  group by grantee order by grantee;

-- Rollback (run manually only if this table must be removed; deletes all rows
-- and loses the record of who booked, though the calendar events remain):
-- drop table if exists public.booked_calls;
-- NOTIFY pgrst, 'reload schema';
