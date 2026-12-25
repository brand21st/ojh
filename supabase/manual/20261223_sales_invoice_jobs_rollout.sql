-- PRODUCTION RUNBOOK, not a migration. Turns on automatic sales invoices without issuing the
-- old backlog. Run in this order:
--
--   A. Deploy the build where runAutoSalesInvoice skips cancelled orders.
--   B. Run steps 1 to 3 below.
--   C. Only then create a separate Coolify task, postbus-sales-invoice-drain, every minute:
--      JOB_TYPES=sales-invoice-issue node scripts/drain-jobs.mjs
--      (Coolify limits a command to 255 characters, so it does not fit in postbus-other-drain.)
--
-- C before B would issue numbered invoices for the backlog, dated the day they run. Issued
-- numbers cannot be taken back.

-- 1. Expect one workspace, 242 jobs, none attempted. Stop if this differs.
select organization_id, count(*) as jobs, max(attempt_count) as attempts,
       min(created_at) as oldest, max(created_at) as newest
from public.background_jobs
where job_type = 'sales-invoice-issue'
  and status = 'QUEUED'
  and created_at < '2026-12-12 00:00+00'
group by organization_id;

-- 2. Orders to show the merchant: cancelled orders are left out. They decide which need an invoice.
select o.order_number, o.created_at, o.status, o.payment_status, o.total_amount
from public.background_jobs j
join public.orders o on o.id = j.entity_id and o.organization_id = j.organization_id
where j.job_type = 'sales-invoice-issue'
  and j.created_at < '2026-12-12 00:00+00'
  and j.status in ('QUEUED', 'CANCELLED')
  and o.status <> 'CANCELLED'
order by o.created_at;

-- 3. Set the backlog aside. The rows stay, and CANCELLED jobs are never claimed. The block
--    changes nothing unless it matches exactly 242 rows.
do $$
declare
  changed integer;
begin
  update public.background_jobs
     set status = 'CANCELLED',
         completed_at = now(),
         last_error = 'Set aside: queued before automatic sales invoices ran. Not issued.',
         last_error_code = 'BACKLOG_SET_ASIDE'
   where job_type = 'sales-invoice-issue'
     and status = 'QUEUED'
     and attempt_count = 0
     and created_at < '2026-12-12 00:00+00';
  get diagnostics changed = row_count;
  if changed <> 242 then
    raise exception 'Expected 242 backlog jobs, matched %. Nothing was changed.', changed;
  end if;
end $$;

-- Undo step 3 (only while sales-invoice-issue is in no lane):
-- update public.background_jobs
--    set status = 'QUEUED', completed_at = null, last_error = null, last_error_code = null
--  where job_type = 'sales-invoice-issue' and last_error_code = 'BACKLOG_SET_ASIDE';
