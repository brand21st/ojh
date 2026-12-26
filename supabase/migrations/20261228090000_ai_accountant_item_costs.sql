-- AI Accountant: costs and GST rates per sold item (Shopify variant, SKU or
-- name), batch posting, cost coverage and COD ageing. Additive only.
-- Members may read the new tables; every write goes through the service role.

-- ---------------------------------------------------------------------------
-- Items, their costs, and the state of the books update
-- ---------------------------------------------------------------------------
create table if not exists public.accounting_items (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  item_key text not null,
  title text not null,
  variant text,
  sku text,
  hsn_sac text,
  rate_bps integer check (rate_bps between 0 and 4000),
  updated_at timestamptz not null default now(),
  primary key (organization_id, item_key)
);

create table if not exists public.accounting_item_costs (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  item_key text not null,
  effective_from date not null,
  unit_cost_paise bigint not null check (unit_cost_paise > 0),
  created_by uuid,
  created_at timestamptz not null default now(),
  primary key (organization_id, item_key, effective_from)
);

alter table public.accounting_settings
  add column if not exists update_state jsonb not null default '{}'::jsonb,
  -- Sales before this day carry no GST. Null: every sale does.
  add column if not exists gst_registered_from date;

-- Every posted entry and line is checked by entry_id alone (accounting_assert_entry_balanced).
-- Without this index each check reads the lines of all workspaces.
create index if not exists journal_lines_entry_idx on public.journal_lines (entry_id);

alter table public.accounting_items enable row level security;
alter table public.accounting_item_costs enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array['accounting_items', 'accounting_item_costs']
  loop
    execute format('drop policy if exists %I_tenant_read on public.%I', t, t);
    execute format(
      'create policy %I_tenant_read on public.%I for select using (public.is_org_member(organization_id))',
      t, t
    );
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Item identity. itemKey() in modules/ai-accountant/items.ts must match.
-- ---------------------------------------------------------------------------
create or replace function public.accounting_item_key(
  p_variant_id text,
  p_sku text,
  p_title text,
  p_variant text
)
returns text
language sql
immutable
security definer
set search_path = public
as $$
  select case
    when trim(p_variant_id) <> '' then 'v:' || trim(p_variant_id)
    when trim(p_sku) <> '' then 's:' || lower(trim(p_sku))
    else 't:' || lower(trim(coalesce(p_title, ''))) || '|' || lower(trim(coalesce(p_variant, '')))
  end;
$$;

-- ---------------------------------------------------------------------------
-- Posts many entries in one call. Input: [{ entry, lines }], each as taken by
-- accounting_post_entry. Returns one row per input with its position from 0
-- and either the entry id or why it was refused, as "SQLSTATE: message".
-- ---------------------------------------------------------------------------
create or replace function public.accounting_post_entries(
  p_org uuid,
  p_entries jsonb
)
returns table (idx integer, entry_id uuid, error text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_position bigint;
begin
  if jsonb_typeof(p_entries) is distinct from 'array' then
    raise exception 'entries must be a JSON array' using errcode = '22023';
  end if;

  for v_item, v_position in
    select e.value, e.ordinality from jsonb_array_elements(p_entries) with ordinality as e
  loop
    idx := (v_position - 1)::integer;
    entry_id := null;
    error := null;
    begin
      if jsonb_typeof(v_item->'entry') is distinct from 'object' then
        raise exception 'journal entry details are missing' using errcode = '22023';
      end if;
      entry_id := public.accounting_post_entry(p_org, v_item->'entry', v_item->'lines');
      -- Run the deferred balance check here, so it can fail only this entry.
      set constraints all immediate;
    exception when others then
      entry_id := null;
      error := sqlstate || ': ' || sqlerrm;
    end;
    -- Back to deferred: the next entry's first line cannot balance on its own.
    set constraints all deferred;
    return next;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Items in orders booked since a date (IST). The status list matches
-- NOT_DISPATCHED in modules/ai-accountant/ledger. Orders are reduced to one row
-- first, so an order with two parcels counts its quantities once.
-- ---------------------------------------------------------------------------
create or replace function public.accounting_sold_items(p_org uuid, p_since date)
returns table (
  item_key text,
  title text,
  variant text,
  sku text,
  orders integer,
  quantity integer,
  last_sold date,
  hsn_sac text,
  rate_bps integer,
  unit_cost_paise bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with booked as (
    select s.order_id, max(s.booked_at) as booked_at
    from public.shipments s
    where s.organization_id = p_org
      and s.booked_at >= p_since::timestamp at time zone 'Asia/Kolkata'
      and s.status::text not in ('DRAFT', 'VALIDATING', 'QUEUED', 'BOOKING', 'FAILED', 'CANCELLED', 'RECOVERY_REQUIRED')
    group by s.order_id
  ),
  lines as (
    select public.accounting_item_key(li.shopify_variant_id, li.sku, li.title, li.variant) as key,
           li.id, li.order_id, li.title, li.variant, li.sku, li.quantity, b.booked_at
    from booked b
    join public.order_line_items li
      on li.order_id = b.order_id
     and li.organization_id = p_org
  ),
  totals as (
    select l.key,
           count(distinct l.order_id)::integer as orders,
           sum(l.quantity)::integer as quantity,
           (max(l.booked_at) at time zone 'Asia/Kolkata')::date as last_sold
    from lines l
    group by l.key
  ),
  newest as (
    select distinct on (l.key) l.key, l.title, l.variant, l.sku
    from lines l
    order by l.key, l.booked_at desc, l.id
  )
  select t.key, n.title, n.variant, n.sku, t.orders, t.quantity, t.last_sold,
         i.hsn_sac, i.rate_bps, c.unit_cost_paise
  from totals t
  join newest n on n.key = t.key
  left join public.accounting_items i
    on i.organization_id = p_org and i.item_key = t.key
  left join lateral (
    select ic.unit_cost_paise
    from public.accounting_item_costs ic
    where ic.organization_id = p_org
      and ic.item_key = t.key
      and ic.effective_from <= (now() at time zone 'Asia/Kolkata')::date
    order by ic.effective_from desc
    limit 1
  ) c on true
  order by t.orders desc, t.key;
$$;

-- ---------------------------------------------------------------------------
-- How many of the items above lack a cost or a GST rate, and how many orders
-- hold at least one item without a cost. An order with two such items counts
-- once. Booking and key rules must stay the same as in accounting_sold_items.
-- ---------------------------------------------------------------------------
create or replace function public.accounting_items_todo(p_org uuid, p_since date)
returns table (items integer, items_missing_cost integer, orders_missing_cost integer, items_missing_rate integer)
language sql
stable
security definer
set search_path = public
as $$
  with lines as (
    select distinct li.order_id, public.accounting_item_key(li.shopify_variant_id, li.sku, li.title, li.variant) as key
    from public.shipments s
    join public.order_line_items li
      on li.order_id = s.order_id
     and li.organization_id = p_org
    where s.organization_id = p_org
      and s.booked_at >= p_since::timestamp at time zone 'Asia/Kolkata'
      and s.status::text not in ('DRAFT', 'VALIDATING', 'QUEUED', 'BOOKING', 'FAILED', 'CANCELLED', 'RECOVERY_REQUIRED')
  ),
  sold as (
    select k.key,
           exists (
             select 1 from public.accounting_item_costs ic
             where ic.organization_id = p_org
               and ic.item_key = k.key
               and ic.effective_from <= (now() at time zone 'Asia/Kolkata')::date
           ) as has_cost,
           exists (
             select 1 from public.accounting_items i
             where i.organization_id = p_org and i.item_key = k.key and i.rate_bps is not null
           ) as has_rate
    from (select distinct l.key from lines l) k
  )
  select count(*)::integer,
         (count(*) filter (where not sold.has_cost))::integer,
         (select count(distinct l.order_id)::integer from lines l join sold o on o.key = l.key where not o.has_cost),
         (count(*) filter (where not sold.has_rate))::integer
  from sold;
$$;

-- ---------------------------------------------------------------------------
-- Of the sales in a period that were not returned, how many have a product
-- cost. A return in any later period counts. A null bound is open, as in
-- accounting_account_totals. One pass over the workspace's order entries.
-- ---------------------------------------------------------------------------
create or replace function public.accounting_cost_coverage(p_org uuid, p_from date, p_to date)
returns table (orders integer, costed integer)
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer, (count(*) filter (where o.has_cost))::integer
  from (
    select bool_or(e.source_event = 'cogs') as has_cost
    from public.journal_entries e
    where e.organization_id = p_org
      and e.source_type = 'order'
      and e.source_id is not null -- lets the planner use journal_entries_source_uidx
      and e.source_event in ('sale', 'cogs', 'rto')
      and e.status = 'POSTED'
    group by e.source_id
    having bool_or(
        e.source_event = 'sale'
        and (p_from is null or e.entry_date >= p_from)
        and (p_to is null or e.entry_date <= p_to)
      )
      and not bool_or(e.source_event = 'rto')
  ) o;
$$;

-- ---------------------------------------------------------------------------
-- COD not yet matched to a payment report, by IST days since booking. Only
-- age groups that hold parcels are returned.
-- ---------------------------------------------------------------------------
create or replace function public.accounting_cod_outstanding(p_org uuid, p_today date)
returns table (bucket text, parcels integer, amount_paise bigint)
language sql
stable
security definer
set search_path = public
as $$
  with waiting as (
    select p_today - (s.booked_at at time zone 'Asia/Kolkata')::date as days,
           round(s.cod_amount * 100)::bigint as paise
    from public.shipments s
    left join public.accounting_settings st on st.organization_id = s.organization_id
    where s.organization_id = p_org
      and s.booked_at is not null
      and upper(s.payment_mode) = 'COD'
      and s.cod_amount > 0
      and s.status::text not in (
        'DRAFT', 'VALIDATING', 'QUEUED', 'BOOKING', 'FAILED', 'CANCELLED', 'RECOVERY_REQUIRED', 'RTO'
      )
      and (st.books_start_date is null or (s.booked_at at time zone 'Asia/Kolkata')::date >= st.books_start_date)
      and not exists (
        select 1 from public.cod_reconciliations r
        where r.organization_id = p_org
          and r.shipment_id = s.id
          and r.status in ('RECONCILED', 'WRITTEN_OFF')
      )
  )
  select case when w.days <= 15 then '0-15' when w.days <= 30 then '16-30' else '30+' end,
         count(*)::integer,
         sum(w.paise)::bigint
  from waiting w
  group by 1
  order by min(w.days);
$$;

revoke all on function public.accounting_item_key(text, text, text, text) from public, anon, authenticated;
grant execute on function public.accounting_item_key(text, text, text, text) to service_role;
revoke all on function public.accounting_post_entries(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.accounting_post_entries(uuid, jsonb) to service_role;
revoke all on function public.accounting_sold_items(uuid, date) from public, anon, authenticated;
grant execute on function public.accounting_sold_items(uuid, date) to service_role;
revoke all on function public.accounting_items_todo(uuid, date) from public, anon, authenticated;
grant execute on function public.accounting_items_todo(uuid, date) to service_role;
revoke all on function public.accounting_cost_coverage(uuid, date, date) from public, anon, authenticated;
grant execute on function public.accounting_cost_coverage(uuid, date, date) to service_role;
revoke all on function public.accounting_cod_outstanding(uuid, date) from public, anon, authenticated;
grant execute on function public.accounting_cod_outstanding(uuid, date) to service_role;
