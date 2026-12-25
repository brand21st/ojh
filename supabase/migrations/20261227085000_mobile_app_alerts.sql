-- PostBus mobile app: which phones to alert, and one alert per new order.
--
-- An alert is written the moment an order is ready for the seller:
--   * SHOPIFY / WOOCOMMERCE / API orders: when the order row is created.
--   * WhatsApp and online store orders: when the customer confirms or pays, which is when PostBus
--     already writes the matching dashboard notification.
-- Orders the seller types in or uploads themselves never alert.
-- The open app hears about alerts over Realtime; /api/cron/mobile-alerts sends the push.

set local lock_timeout = '3s';

create table if not exists public.mobile_devices (
  id uuid primary key default gen_random_uuid(),
  -- Random id made by the app on first launch. One row per installed app.
  device_id uuid not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  platform text not null check (platform in ('android', 'ios')),
  -- Null until push is set up on the phone; the open app still works without it.
  push_token text unique,
  sound boolean not null default true,
  vibrate boolean not null default true,
  -- Minutes after midnight, India time. Both null = no quiet hours.
  quiet_from smallint check (quiet_from between 0 and 1439),
  quiet_to smallint check (quiet_to between 0 and 1439),
  app_version text,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check ((quiet_from is null) = (quiet_to is null))
);

create index if not exists mobile_devices_org_idx on public.mobile_devices (organization_id);
create index if not exists mobile_devices_user_idx on public.mobile_devices (user_id);

-- Push tokens are secrets: only the server reads or writes this table.
alter table public.mobile_devices enable row level security;
revoke all on public.mobile_devices from anon, authenticated;
grant all on public.mobile_devices to service_role;

create table if not exists public.mobile_order_alerts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null unique references public.orders(id) on delete cascade,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  attempts smallint not null default 0
);

create index if not exists mobile_order_alerts_due_idx
  on public.mobile_order_alerts (created_at) where sent_at is null;
create index if not exists mobile_order_alerts_org_idx
  on public.mobile_order_alerts (organization_id, created_at desc);

alter table public.mobile_order_alerts enable row level security;
revoke all on public.mobile_order_alerts from anon, authenticated;
grant select on public.mobile_order_alerts to authenticated;
grant all on public.mobile_order_alerts to service_role;

drop policy if exists mobile_order_alerts_member_read on public.mobile_order_alerts;
create policy mobile_order_alerts_member_read on public.mobile_order_alerts
  for select to authenticated
  using (organization_id in (
    select m.organization_id from public.organization_members m
    where m.user_id = (select auth.uid()) and m.status = 'ACTIVE'
  ));

create or replace function public.record_mobile_order_alert(p_organization_id uuid, p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Workspaces that never installed the app cost one indexed lookup.
  if not exists (select 1 from mobile_devices where organization_id = p_organization_id) then
    return;
  end if;
  insert into mobile_order_alerts (organization_id, order_id)
  values (p_organization_id, p_order_id)
  on conflict (order_id) do nothing;
exception when others then
  -- A phone alert must never stop an order from being saved.
  raise warning 'mobile alert skipped for order %: %', p_order_id, sqlerrm;
end;
$$;

revoke all on function public.record_mobile_order_alert(uuid, uuid) from public, anon, authenticated;

create or replace function public.mobile_alert_on_order_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ordered_at timestamptz;
begin
  begin
    v_ordered_at := (new.metadata->>'source_created_at')::timestamptz;
  exception when others then
    v_ordered_at := null;
  end;
  -- A first store sync brings in old orders; those are not news.
  if v_ordered_at is null or v_ordered_at > now() - interval '24 hours' then
    perform public.record_mobile_order_alert(new.organization_id, new.id);
  end if;
  return null;
end;
$$;

drop trigger if exists orders_mobile_alert on public.orders;
create trigger orders_mobile_alert
  after insert on public.orders
  for each row
  when (new.source::text in ('SHOPIFY', 'WOOCOMMERCE', 'API') and new.status::text in ('IMPORTED', 'READY'))
  execute function public.mobile_alert_on_order_insert();

create or replace function public.mobile_alert_on_notification_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.record_mobile_order_alert(new.organization_id, new.entity_id);
  return null;
end;
$$;

drop trigger if exists notifications_mobile_alert on public.notifications;
create trigger notifications_mobile_alert
  after insert on public.notifications
  for each row
  when (
    new.type in ('whatsapp.order_created', 'storefront.online_payment_received')
    and new.entity_type = 'order'
    and new.entity_id is not null
  )
  execute function public.mobile_alert_on_notification_insert();

revoke all on function public.mobile_alert_on_order_insert() from public, anon, authenticated;
revoke all on function public.mobile_alert_on_notification_insert() from public, anon, authenticated;

-- Hands each due alert to one sender. A sender that dies is retried after two minutes, three times at
-- most, and an alert older than an hour is no longer worth a sound.
create or replace function public.claim_mobile_order_alerts(p_limit integer default 200)
returns setof public.mobile_order_alerts
language sql
security definer
set search_path = public
as $$
  update mobile_order_alerts a
  set claimed_at = now(), attempts = a.attempts + 1
  where a.id in (
    select d.id from mobile_order_alerts d
    where d.sent_at is null
      and d.attempts < 3
      and d.created_at > now() - interval '1 hour'
      and (d.claimed_at is null or d.claimed_at < now() - interval '2 minutes')
    order by d.created_at
    limit greatest(1, least(p_limit, 500))
    for update skip locked
  )
  returning a.*;
$$;

revoke all on function public.claim_mobile_order_alerts(integer) from public, anon, authenticated;
grant execute on function public.claim_mobile_order_alerts(integer) to service_role;

do $$
begin
  alter publication supabase_realtime add table public.mobile_order_alerts;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;
