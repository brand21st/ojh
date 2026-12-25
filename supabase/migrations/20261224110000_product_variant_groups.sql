-- Sizes and colours. Each variant stays an ordinary product with its own SKU, price and stock;
-- product_groups joins them, and public_store_catalog_page returns one row per group for the store.
-- Additive only: products without a group are listed exactly as before.
--
-- Needs Postgres 15 or newer, for "on delete set null (group_id)".

-- Fail fast instead of queueing live traffic behind this if products is busy; it is safe to retry.
set local lock_timeout = '3s';

-- Returns what is wrong with a list of options, or null when it is fine.
create or replace function public.product_options_problem(p_options jsonb)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  v_option jsonb;
  v_value jsonb;
  v_text text;
  v_names text[] := '{}';
  v_values text[];
  v_list_problem constant text := 'Add between 1 and 3 options, such as Size or Colour.';
  v_name_problem constant text := 'Option names must be 1 to 30 characters, without spaces at the start or end.';
  v_count_problem constant text := 'Each option needs between 1 and 30 values.';
  v_value_problem constant text := 'Option values must be 1 to 60 characters, without spaces at the start or end.';
begin
  if jsonb_typeof(p_options) is distinct from 'array' then
    return v_list_problem;
  end if;
  if jsonb_array_length(p_options) not between 1 and 3 then
    return v_list_problem;
  end if;

  for v_option in select e from jsonb_array_elements(p_options) e loop
    if jsonb_typeof(v_option -> 'name') is distinct from 'string' then
      return v_name_problem;
    end if;
    v_text := v_option ->> 'name';
    if v_text <> btrim(v_text) or char_length(v_text) not between 1 and 30 then
      return v_name_problem;
    end if;
    if lower(v_text) = any (v_names) then
      return 'Two options have the same name.';
    end if;
    v_names := v_names || lower(v_text);

    if jsonb_typeof(v_option -> 'values') is distinct from 'array' then
      return v_count_problem;
    end if;
    if jsonb_array_length(v_option -> 'values') not between 1 and 30 then
      return v_count_problem;
    end if;
    v_values := '{}';
    for v_value in select e from jsonb_array_elements(v_option -> 'values') e loop
      if jsonb_typeof(v_value) <> 'string' then
        return v_value_problem;
      end if;
      v_text := v_value #>> '{}';
      if v_text <> btrim(v_text) or char_length(v_text) not between 1 and 60 then
        return v_value_problem;
      end if;
      if v_text = any (v_values) then
        return 'An option has the same value twice.';
      end if;
      v_values := v_values || v_text;
    end loop;
  end loop;
  return null;
end;
$$;

create table if not exists public.product_groups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  options jsonb not null,
  source text,
  external_product_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_groups_id_org_uidx unique (id, organization_id),
  constraint product_groups_external_uidx unique (organization_id, source, external_product_id),
  constraint product_groups_name_chk check (char_length(btrim(name)) between 1 and 200),
  constraint product_groups_options_chk check (public.product_options_problem(options) is null),
  constraint product_groups_source_chk check (
    (source is null and external_product_id is null)
    or (
      source is not null and source in ('shopify', 'woocommerce')
      and external_product_id is not null and char_length(external_product_id) between 1 and 64
    )
  )
);

comment on table public.product_groups is
  'Products that are sizes or colours of one item. options: [{ "name": "Size", "values": ["S","M"] }].';

drop trigger if exists set_product_groups_updated_at on public.product_groups;
create trigger set_product_groups_updated_at
  before update on public.product_groups
  for each row execute function public.set_updated_at();

alter table public.products
  add column if not exists group_id uuid,
  add column if not exists option_values jsonb not null default '{}'::jsonb,
  add column if not exists variant_position integer not null default 0;

comment on column public.products.option_values is
  'This variant''s choice for each option of its group: { "Size": "M" }. Means nothing while group_id is null.';

-- The workspace is part of the key, so a product can never join another workspace's group.
do $$ begin
  alter table public.products
    add constraint products_group_fk
    foreign key (group_id, organization_id) references public.product_groups (id, organization_id)
    on delete set null (group_id);
exception when duplicate_object then null;
end $$;

-- Also serves the lookup of a group's members.
create unique index if not exists products_group_options_uidx
  on public.products (group_id, option_values)
  where group_id is not null;

alter table public.product_groups enable row level security;

drop policy if exists product_groups_select on public.product_groups;
create policy product_groups_select on public.product_groups
  for select to authenticated
  using (organization_id = any (array(select public.current_member_org_ids())));

-- One policy per write, not "for all": that would also run the role check on every row read.
drop policy if exists product_groups_insert on public.product_groups;
create policy product_groups_insert on public.product_groups
  for insert to authenticated with check (public.inventory_writer(organization_id));
drop policy if exists product_groups_update on public.product_groups;
create policy product_groups_update on public.product_groups
  for update to authenticated using (public.inventory_writer(organization_id))
  with check (public.inventory_writer(organization_id));
drop policy if exists product_groups_delete on public.product_groups;
create policy product_groups_delete on public.product_groups
  for delete to authenticated using (public.inventory_writer(organization_id));

revoke all on table public.product_groups from public, anon, authenticated;
grant select, insert, update, delete on table public.product_groups to authenticated, service_role;

-- Creates or updates a group together with its variants, all or nothing.
-- p_members: [{ "productId": uuid|null, "values": { "Size": "M" }, "sku", "price", "compareAtPrice", "stock" }]
-- in display order. A null productId creates a product copied from p_base_product_id. Stock is used only
-- for new products. Members left out are ungrouped, never deleted.
-- p_expected: [{ "productId", "sku", "price", "compareAtPrice" }], every member as the caller last read it (for a
-- new group, the base product). The save stops when that is no longer true. Null skips the check.
create or replace function public.save_product_group(
  p_organization_id uuid,
  p_group_id uuid,
  p_base_product_id uuid,
  p_name text,
  p_options jsonb,
  p_members jsonb,
  p_expected jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_problem text := public.product_options_problem(p_options);
  v_member jsonb;
  v_position integer;
  v_values jsonb;
  v_sku text;
  v_price numeric;
  v_compare numeric;
  v_stock numeric;
  v_id uuid;
  v_ids uuid[] := '{}';
  v_created uuid[] := '{}';
  v_combinations jsonb[] := '{}';
  v_skus text[] := '{}';
  v_group_id uuid := p_group_id;
  v_base public.products;
  v_taken text;
  v_suffix text;
  v_new_name text;
  v_constraint text;
begin
  if auth.uid() is not null and not public.inventory_writer(p_organization_id) then
    raise exception 'You do not have permission to change products.' using errcode = '42501';
  end if;

  if char_length(v_name) not between 1 and 200 then
    raise exception 'Enter a name between 1 and 200 characters.' using errcode = 'P0001';
  end if;
  if v_problem is not null then
    raise exception '%', v_problem using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_members) is distinct from 'array' then
    raise exception 'Add between 1 and 100 variants.' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_members) not between 1 and 100 then
    raise exception 'Add between 1 and 100 variants.' using errcode = 'P0001';
  end if;

  for v_member in select e from jsonb_array_elements(p_members) e loop
    v_values := v_member -> 'values';
    if jsonb_typeof(v_values) is distinct from 'object' then
      raise exception 'Choose one of the listed values for every option of each variant.' using errcode = 'P0001';
    end if;
    if (select count(*) from jsonb_object_keys(v_values)) <> jsonb_array_length(p_options)
      or exists (
        select 1
        from jsonb_array_elements(p_options) o
        where not coalesce((o -> 'values') @> jsonb_build_array(v_values -> (o ->> 'name')), false)
      )
    then
      raise exception 'Choose one of the listed values for every option of each variant.' using errcode = 'P0001';
    end if;
    if v_values = any (v_combinations) then
      raise exception 'Two variants have the same options.' using errcode = 'P0001';
    end if;
    v_combinations := v_combinations || v_values;

    v_sku := btrim(coalesce(v_member ->> 'sku', ''));
    if char_length(v_sku) not between 1 and 64 then
      raise exception 'Enter a SKU of 1 to 64 characters for every variant.' using errcode = 'P0001';
    end if;
    if lower(v_sku) = any (v_skus) then
      raise exception 'Two variants have the same SKU.' using errcode = 'P0001';
    end if;
    v_skus := v_skus || lower(v_sku);

    v_price := case when jsonb_typeof(v_member -> 'price') = 'number' then (v_member ->> 'price')::numeric end;
    if v_price is null or v_price < 0 or round(v_price, 2) > 9999999999.99 then
      raise exception 'Enter a price of 0 or more for every variant.' using errcode = 'P0001';
    end if;

    if coalesce(jsonb_typeof(v_member -> 'compareAtPrice'), 'null') <> 'null' then
      v_compare := case when jsonb_typeof(v_member -> 'compareAtPrice') = 'number' then (v_member ->> 'compareAtPrice')::numeric end;
      if v_compare is null or v_compare < 0 or round(v_compare, 2) > 9999999999.99 then
        raise exception 'The compare-at price must be 0 or more.' using errcode = 'P0001';
      end if;
    end if;

    if coalesce(jsonb_typeof(v_member -> 'stock'), 'null') <> 'null' then
      v_stock := case when jsonb_typeof(v_member -> 'stock') = 'number' then (v_member ->> 'stock')::numeric end;
      if v_stock is null or v_stock < 0 or v_stock <> trunc(v_stock) or v_stock > 2147483647 then
        raise exception 'Stock must be a whole number, 0 or more.' using errcode = 'P0001';
      end if;
    end if;

    if v_member ->> 'productId' is not null then
      if v_member ->> 'productId' !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
        raise exception 'Product not found. Refresh the page and try again.' using errcode = 'P0002';
      end if;
      v_id := (v_member ->> 'productId')::uuid;
      if v_id = any (v_ids) then
        raise exception 'The same product is listed twice.' using errcode = 'P0001';
      end if;
      v_ids := v_ids || v_id;
    end if;
  end loop;

  -- Lock the group first, then its products by id, so two saves queue up instead of mixing. The group lock
  -- also stops products joining it meanwhile. "no key update" lets orders for these products carry on.
  if v_group_id is not null then
    perform 1 from public.product_groups g
    where g.id = v_group_id and g.organization_id = p_organization_id
    for update;
    if not found then
      raise exception 'This group of variants was not found. Refresh the page and try again.' using errcode = 'P0002';
    end if;
  end if;

  perform 1 from public.products p
  where p.organization_id = p_organization_id
    and (p.id = any (v_ids) or p.id = p_base_product_id or p.group_id = v_group_id)
  order by p.id
  for no key update;

  select p.* into v_base from public.products p
  where p.id = p_base_product_id and p.organization_id = p_organization_id;
  if v_base.id is null
    or (select count(*) from public.products p where p.id = any (v_ids) and p.organization_id = p_organization_id)
      <> cardinality(v_ids)
  then
    raise exception 'Product not found. Refresh the page and try again.' using errcode = 'P0002';
  end if;

  select p.name into v_taken from public.products p
  where p.id = any (v_ids) and p.group_id is not null and p.group_id is distinct from v_group_id
  order by p.id
  limit 1;
  if found then
    raise exception '"%" already belongs to another group of variants. Remove it from that group first.', v_taken
      using errcode = 'P0001';
  end if;

  if p_expected is not null and exists (
    select 1
    from (
      select p.id::text as id, p.sku, p.price, p.compare_at_price
      from public.products p
      where p.organization_id = p_organization_id
        and case when v_group_id is null then p.id = p_base_product_id else p.group_id = v_group_id end
    ) now
    full join (
      select lower(e ->> 'productId') as id, e ->> 'sku' as sku,
        (e ->> 'price')::numeric as price, (e ->> 'compareAtPrice')::numeric as compare_at_price
      from jsonb_array_elements(p_expected) e
    ) loaded on loaded.id = now.id
    where now.id is null or loaded.id is null
      or (now.sku, now.price, now.compare_at_price) is distinct from (loaded.sku, loaded.price, loaded.compare_at_price)
  ) then
    raise exception 'These variants were changed by someone else. Refresh the page and try again.' using errcode = 'P0001';
  end if;

  if v_group_id is null then
    insert into public.product_groups (organization_id, name, options)
    values (p_organization_id, v_name, p_options)
    returning id into v_group_id;
  else
    update public.product_groups set name = v_name, options = p_options where id = v_group_id;

    -- Detach everyone first, so two variants can swap options.
    update public.products
    set group_id = null, option_values = '{}'::jsonb, variant_position = 0
    where group_id = v_group_id and organization_id = p_organization_id;
  end if;

  begin
    -- Park the SKUs that change, so two variants can swap those too.
    update public.products p
    set sku = 'changing-' || p.id
    from jsonb_array_elements(p_members) m
    where p.organization_id = p_organization_id
      and p.id = (m ->> 'productId')::uuid
      and p.sku <> btrim(m ->> 'sku');

    for v_member, v_position in
      select e, (n - 1)::integer from jsonb_array_elements(p_members) with ordinality as t(e, n) order by n
    loop
      v_id := (v_member ->> 'productId')::uuid;
      v_values := v_member -> 'values';
      v_sku := btrim(v_member ->> 'sku');
      v_price := (v_member ->> 'price')::numeric;
      v_compare := (v_member ->> 'compareAtPrice')::numeric;

      if v_id is not null then
        update public.products
        set sku = v_sku, price = v_price, compare_at_price = v_compare,
          group_id = v_group_id, option_values = v_values, variant_position = v_position
        where id = v_id and organization_id = p_organization_id;
      else
        select ' - ' || string_agg(v_values ->> (o ->> 'name'), ' / ' order by n) into v_suffix
        from jsonb_array_elements(p_options) with ordinality as t(o, n);
        v_new_name := left(v_name, 200 - char_length(v_suffix)) || v_suffix;

        v_id := public.create_inventory_product(
          p_organization_id, v_new_name, v_sku, v_price, v_base.weight_grams,
          v_base.prepaid_enabled, v_base.cod_enabled, v_base.cod_advance_percent,
          coalesce((v_member ->> 'stock')::numeric, 0)::integer
        );
        -- The slug rule of 20261007060000_inventory_master_analytics.sql.
        update public.products
        set public_slug = coalesce(
              nullif(trim(both '-' from regexp_replace(lower(v_new_name), '[^a-z0-9]+', '-', 'g')), ''),
              'product'
            ) || '-' || right(replace(v_id::text, '-', ''), 6),
          compare_at_price = v_compare,
          description = v_base.description,
          length_cm = v_base.length_cm,
          width_cm = v_base.width_cm,
          height_cm = v_base.height_cm,
          low_stock_threshold = v_base.low_stock_threshold,
          return_available = v_base.return_available,
          store_visible = v_base.store_visible,
          active = v_base.active,
          group_id = v_group_id,
          option_values = v_values,
          variant_position = v_position
        where id = v_id;

        insert into public.product_category_members (product_id, category_id, organization_id)
        select v_id, c.category_id, c.organization_id
        from public.product_category_members c
        where c.product_id = v_base.id and c.organization_id = p_organization_id;

        v_created := v_created || v_id;
      end if;
    end loop;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'products_org_sku_uidx' then
      raise exception 'The SKU % is already used by another product.', v_sku using errcode = '23505';
    end if;
    raise;
  end;

  -- A coupon for the copied product covers its new variants too. Coupons hold at most 200 products.
  if v_created <> '{}' then
    perform 1 from public.storefront_coupons c
    where c.organization_id = p_organization_id and c.applies_to = 'PRODUCTS' and v_base.id = any (c.product_ids)
    order by c.id
    for no key update;

    update public.storefront_coupons c
    set product_ids = (c.product_ids || v_created)[1:200]
    where c.organization_id = p_organization_id and c.applies_to = 'PRODUCTS' and v_base.id = any (c.product_ids);
  end if;

  return v_group_id;
end;
$$;

-- One product per card: a group is represented by its first in-stock variant that matches the filters.
-- p_category_query is the search text for category names, when it differs from p_query.
create or replace function public.public_store_catalog_page(
  p_organization_id uuid,
  p_query text,
  p_category_id uuid,
  p_price_min numeric,
  p_price_max numeric,
  p_in_stock boolean,
  p_sort text,
  p_limit integer,
  p_offset integer,
  p_category_query text default null
)
returns table (product_id uuid, total_count bigint)
language sql
stable
security invoker
set search_path = public
as $$
  with search as (
    select '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pattern
    where btrim(p_query) <> ''
  ), category_search as (
    select '%' || replace(replace(replace(btrim(t.q), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pattern
    from (select coalesce(p_category_query, p_query) as q) t
    where btrim(t.q) <> ''
  ), category_matches as (
    select m.product_id
    from public.product_categories c
    join category_search s on c.name ilike s.pattern
    join public.product_category_members m on m.category_id = c.id
    where c.organization_id = p_organization_id and m.organization_id = p_organization_id
  ), matching as (
    select
      p.id,
      p.price,
      p.created_at,
      coalesce(g.name, p.name) as title,
      coalesce(p.group_id, p.id) as card_id,
      p.variant_position,
      coalesce(b.on_hand, 0) > 0 as in_stock
    from public.products p
    left join public.product_groups g on g.id = p.group_id and g.organization_id = p_organization_id
    left join public.inventory_balances b on b.product_id = p.id and b.organization_id = p_organization_id
    where p.organization_id = p_organization_id
      and p.active
      and p.store_visible
      and (p_price_min is null or p.price >= p_price_min)
      and (p_price_max is null or p.price <= p_price_max)
      and (p_in_stock is not true or b.on_hand > 0)
      and (
        p_category_id is null
        or p.id in (
          select m.product_id
          from public.product_category_members m
          where m.organization_id = p_organization_id and m.category_id = p_category_id
        )
      )
      and (
        (not exists (select 1 from search) and not exists (select 1 from category_matches))
        or p.name ilike (select pattern from search)
        or p.sku ilike (select pattern from search)
        or g.name ilike (select pattern from search)
        or p.id in (select m.product_id from category_matches m)
      )
  ), cards as (
    select distinct on (card_id) *, max(created_at) over (partition by card_id) as card_created
    from matching
    order by card_id, in_stock desc, variant_position, id
  )
  select id, count(*) over ()
  from cards
  order by
    case when p_sort = 'priceAsc' then price end asc,
    case when p_sort = 'priceDesc' then price end desc,
    case when p_sort = 'name' then title end asc,
    case when p_sort in ('priceAsc', 'priceDesc', 'name') then null else card_created end desc,
    id
  limit least(greatest(p_limit, 1), 48)
  offset greatest(p_offset, 0);
$$;

revoke all on function public.product_options_problem(jsonb) from public, anon;
grant execute on function public.product_options_problem(jsonb) to authenticated, service_role;

revoke all on function public.save_product_group(uuid, uuid, uuid, text, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.save_product_group(uuid, uuid, uuid, text, jsonb, jsonb, jsonb) to authenticated, service_role;

revoke all on function public.public_store_catalog_page(uuid, text, uuid, numeric, numeric, boolean, text, integer, integer, text)
  from public, anon, authenticated;
grant execute on function public.public_store_catalog_page(uuid, text, uuid, numeric, numeric, boolean, text, integer, integer, text)
  to service_role;
