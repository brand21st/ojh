-- PRODUCTION RUNBOOK, not a migration. Adds the missing background_jobs / labels indexes
-- without blocking writes.
--
-- Run at night (IST), ONE STATEMENT AT A TIME, outside a transaction, on a direct or session
-- connection. CREATE INDEX CONCURRENTLY fails inside BEGIN/COMMIT and in `supabase db push`.
--
-- Same indexes as 20261221120000_background_jobs_disk_io_indexes.sql, which must not be applied
-- to production as written: plain CREATE INDEX blocks every job write while it builds, and its two
-- DROP CONSTRAINT lines fail because support_tickets_order_org_fk and support_tickets_shipment_org_fk
-- depend on those constraints. Once these exist, that file's CREATE INDEX lines are no-ops.

-- The default 2 minute limit would cancel a build part-way and leave an INVALID index.
set statement_timeout = 0;
set lock_timeout = '10s';

-- 1. Latest job for a shipment. Used by booking recovery, the order list and enqueue.
create index concurrently if not exists background_jobs_org_type_entity_created_idx
  on public.background_jobs (organization_id, job_type, entity_id, created_at desc);

-- 2. Recent or failed jobs of one type for a workspace.
create index concurrently if not exists background_jobs_org_type_status_created_idx
  on public.background_jobs (organization_id, job_type, status, created_at desc);

-- 3. claim_background_jobs looks for stale RUNNING jobs.
create index concurrently if not exists jobs_stale_running_idx
  on public.background_jobs (locked_at)
  where status = 'RUNNING';

-- 4. Label counts by status.
create index concurrently if not exists labels_org_status_idx
  on public.labels (organization_id, status);

-- 5. Must return no rows. An interrupted build leaves an INVALID index that IF NOT EXISTS then
--    skips: drop it with DROP INDEX CONCURRENTLY and run its CREATE again.
select indexrelid::regclass as invalid_index
from pg_index
where not indisvalid;

-- 6. Refresh planner statistics.
analyze public.background_jobs;
analyze public.labels;
