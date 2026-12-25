-- Whether an outside service answers, as last checked by the booking cron. One row per service.
-- The dashboard reads it to show "India Post is not responding" and "working again" notices.
-- It holds no workspace data, so every signed-in user may read it. Only the server writes it.
--
-- Rollback: drop table public.service_health;

create table if not exists public.service_health (
  service text primary key,
  status text not null default 'up' check (status in ('up', 'down')),
  -- When the current status began.
  since timestamptz not null default now(),
  -- When the latest outage began. Null when none was seen.
  last_down_at timestamptz,
  -- Checks in a row that disagree with the current status, and when the first of them ran.
  pending_count integer not null default 0,
  pending_since timestamptz,
  checked_at timestamptz not null default now()
);

alter table public.service_health enable row level security;

revoke all on table public.service_health from public, anon, authenticated;
grant select on table public.service_health to authenticated;
grant select, insert, update, delete on table public.service_health to service_role;

drop policy if exists service_health_read on public.service_health;
create policy service_health_read on public.service_health
  for select to authenticated using (true);
