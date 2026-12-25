-- Orders that came from Instagram: attaching them to a Buy now tap, and the numbers on the Instagram page.
-- Additive only: one column, three functions and two indexes. Needs 20261227090000_instagram_automation.sql and the
-- merchant_storefront_payments table. Apply BEFORE deploying the code.

-- The newest opening by a person. tapped_at stays the first one: that is what the numbers count.
alter table public.instagram_clicks add column if not exists last_opened_at timestamptz;

create index if not exists instagram_clicks_tapped_idx
  on public.instagram_clicks (organization_id, tapped_at) where tapped_at is not null;
create index if not exists instagram_clicks_ordered_idx
  on public.instagram_clicks (organization_id, last_opened_at) where order_id is not null;

-- Whether this workspace's order counts. A payment row means money was due online, so only a paid one counts.
-- Without a row: COD counts at once, or when the seller has confirmed it if an advance is due first (online or straight
-- to the seller). Anything else counts when the seller has marked it paid.
create or replace function public.instagram_order_counts(p_org uuid, p_order uuid)
returns boolean
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce((
    select o.status <> 'CANCELLED' and coalesce(
      (select p.payment_status = 'PAID'
         from public.merchant_storefront_payments p
        where p.order_id = o.id and p.organization_id = p_org),
      o.payment_status in ('PAID', 'COD')
        or (o.metadata #>> '{storefront,paymentPreference}' = 'COD'
            and o.payment_status not in ('REFUNDED', 'FAILED')
            and (o.payment_status <> 'PENDING'
              -- No advance: missing or zero. Compared as text, so a malformed value cannot fail; it counts as due.
              or coalesce(o.metadata #>> '{storefront,expectedAdvance}', '') ~ '^[0.]*$'))
    )
    from public.orders o
    where o.id = p_order and o.organization_id = p_org
  ), false);
$$;

-- Marks an order as coming from a link that was opened in the last 7 days. One order per click, one click per order, one workspace.
-- An order that does not count (cancelled, or never paid) gives its place to the next one. One that counts keeps it.
create or replace function public.instagram_attach_order(p_org uuid, p_code text, p_order uuid)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  -- Locked first, so of two orders arriving together the second sees the first one.
  perform 1 from public.instagram_clicks where code = p_code and organization_id = p_org for update;
  update public.instagram_clicks
     set order_id = p_order
   where code = p_code
     and organization_id = p_org
     and (order_id is null or not public.instagram_order_counts(p_org, order_id))
     and last_opened_at > now() - interval '7 days'
     and exists (select 1 from public.orders where id = p_order and organization_id = p_org)
     and not exists (select 1 from public.instagram_clicks where order_id = p_order and organization_id = p_org);
  return found;
end;
$$;

-- The last p_days days in India, today included.
create or replace function public.instagram_stats(p_org uuid, p_days int, p_now timestamptz default now())
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with period as (
    select ((p_now at time zone 'Asia/Kolkata')::date - (p_days - 1))::timestamp at time zone 'Asia/Kolkata' as since
  ), placed as (
    select o.total_amount
      from period
      join public.instagram_clicks c
        -- An order is attached at most 7 days after its link was opened. A later opening only moves this forward.
        on c.organization_id = p_org and c.last_opened_at > period.since - interval '7 days'
      join public.orders o
        on o.id = c.order_id and o.organization_id = p_org and o.created_at >= period.since
     where public.instagram_order_counts(p_org, o.id)
  )
  select jsonb_build_object(
    -- last_customer_at is the newest message from the customer, so this is "wrote at least once in the period".
    'chats', (select count(*) from public.instagram_chats, period where organization_id = p_org and last_customer_at >= since),
    'taps', (select count(*) from public.instagram_clicks, period where organization_id = p_org and tapped_at >= since),
    'orders', (select count(*) from placed),
    'sales', (select coalesce(sum(total_amount), 0) from placed)
  );
$$;

revoke all on function public.instagram_order_counts(uuid, uuid) from public, anon, authenticated;
revoke all on function public.instagram_attach_order(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.instagram_stats(uuid, int, timestamptz) from public, anon, authenticated;
grant execute on function public.instagram_order_counts(uuid, uuid) to service_role;
grant execute on function public.instagram_attach_order(uuid, text, uuid) to service_role;
grant execute on function public.instagram_stats(uuid, int, timestamptz) to service_role;
