-- Drop verified-empty unused tables and views (Pack 2):
-- Pre-flight verified 0 rows, 0 live writes, and 0 active code/VPS/n8n references:
--   - public.newsletter_latest_run (view)
--   - public.nurture_due_today (view)
--   - public.nurture_broadcast_recipients (table, 0 rows)
--   - public.nurture_broadcasts (table, 0 rows)
--   - public.listings (table, 0 rows; superseded by public.gy_inventory)
--
-- Intentionally SKIPPED after live code verification:
--   - public.documents: still queried by src/app/(portal)/portal/dashboard/page.tsx:207
--   - fb-lead-images storage bucket: still referenced by src/app/(portal)/portal/leads/{new/actions.ts,[id]/page.tsx,[id]/profile-actions.ts}
--
-- Dropped WITHOUT CASCADE in strict dependency order (views -> child tables -> parent tables).

drop view if exists public.newsletter_latest_run;
drop view if exists public.nurture_due_today;

drop table if exists public.nurture_broadcast_recipients;
drop table if exists public.nurture_broadcasts;
drop table if exists public.listings;
