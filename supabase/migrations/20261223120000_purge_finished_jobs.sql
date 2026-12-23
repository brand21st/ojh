-- background_jobs keeps every finished job for ever: 1.96 million rows on 2026-12-23, most of them old
-- booking and tracking jobs. This function removes those one page at a time. Nothing calls it until the
-- scripts/purge-jobs.mjs task is scheduled, and it only counts unless p_delete is true.
--
-- Removed, when finished and untouched for p_keep_days (7 at least):
--   shipment-booking  when the same shipment has a newer booking job. Force book reads the newest one.
--   tracking-sync     when the workspace has 10 newer ones with the same status. The login hold in
--                     tracking-auth-hold.ts reads the last 10 failures.
-- Every other type stays. vachat-notify and wati-notify rows stop a customer being messaged twice.
--
-- A page is a range of ids, so one pass reads each row once and needs no new index.
-- Deleting a job also deletes its shipment_job_attempts rows (on delete cascade), which nothing reads.
--
-- Rollback: drop function public.purge_finished_jobs(uuid, integer, integer, boolean);

create or replace function public.purge_finished_jobs(
  p_after uuid default '00000000-0000-0000-0000-000000000000',
  p_page integer default 5000,
  p_keep_days integer default 7,
  p_delete boolean default false
)
returns table (scanned integer, matched integer, removed integer, last_id uuid)
language plpgsql
set search_path = public
as $$
declare
  cutoff timestamptz := now() - make_interval(days => greatest(coalesce(p_keep_days, 7), 7));
  page_ids uuid[];
  old_ids uuid[];
begin
  select array_agg(p.id order by p.id) into page_ids
  from (
    select b.id from public.background_jobs b
    where b.id > p_after
    order by b.id
    limit least(greatest(coalesce(p_page, 5000), 1), 10000)
  ) p;

  scanned := coalesce(cardinality(page_ids), 0);
  last_id := page_ids[scanned];
  matched := 0;
  removed := 0;

  if scanned > 0 then
    select array_agg(j.id) into old_ids
    from public.background_jobs j
    where j.id = any (page_ids)
      and j.status in ('SUCCEEDED', 'FAILED', 'CANCELLED')
      and j.created_at < cutoff
      and j.updated_at < cutoff
      and (
        (
          j.job_type = 'shipment-booking'
          and exists (
            select 1 from public.background_jobs n
            where n.organization_id = j.organization_id
              and n.job_type = j.job_type
              and n.entity_id = j.entity_id
              and n.entity_type = j.entity_type
              and n.created_at > j.created_at
          )
        )
        or (
          j.job_type = 'tracking-sync'
          and exists (
            select 1 from public.background_jobs n
            where n.organization_id = j.organization_id
              and n.job_type = j.job_type
              and n.status = j.status
              and n.created_at > j.created_at
            order by n.created_at desc
            offset 9 limit 1
          )
        )
      );
    matched := coalesce(cardinality(old_ids), 0);

    if p_delete and matched > 0 then
      -- The status is checked again: a job put back in the queue meanwhile must survive.
      delete from public.background_jobs j
      where j.id = any (old_ids)
        and j.status in ('SUCCEEDED', 'FAILED', 'CANCELLED');
      get diagnostics removed = row_count;
    end if;
  end if;

  return next;
end;
$$;

revoke all on function public.purge_finished_jobs(uuid, integer, integer, boolean) from public, anon, authenticated;
grant execute on function public.purge_finished_jobs(uuid, integer, integer, boolean) to service_role;
