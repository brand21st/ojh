-- Product search for Instagram replies: every word is scored in one pass over the workspace's products,
-- so a search costs one scan and no product is missed. Additive only: one new function.
--
-- It lists what public_store_catalog_page lists: active, visible products inside the price limits, one per
-- group, looking in product names, SKUs, group names and category names.

-- Up to 24 product ids, best first: more matched words, then in stock, then newest. Without words it lists all.
-- A word no product has is tried again with its first 4 letters, then its last 4, for half a point.
create or replace function public.instagram_product_search(
  p_organization_id uuid,
  p_words text[],
  p_category_ids uuid[],
  p_price_min numeric,
  p_price_max numeric
)
returns table (product_id uuid)
language sql
stable
security invoker
set search_path = public
as $$
  with words as (
    select w.n, lower(w.word) as word, char_length(w.word) as letters
    from unnest(p_words) with ordinality w (word, n)
    where btrim(w.word) <> ''
  ), parts as (
    select n, 0 as step, word as part from words
    union all
    select n, 1, left(word, least(4, letters - 1)) from words where letters >= 4 and word !~ '\d'
    union all
    select n, 2, right(word, least(4, letters - 1)) from words where letters >= 4 and word !~ '\d'
  ), visible as materialized (
    select
      p.id,
      coalesce(p.group_id, p.id) as card_id,
      p.variant_position,
      p.created_at,
      coalesce(b.on_hand, 0) > 0 as in_stock,
      lower(concat_ws(E'\n', p.name, p.sku, g.name, (
        select string_agg(c.name, E'\n')
        from public.product_category_members m
        join public.product_categories c on c.id = m.category_id
        where m.product_id = p.id and m.organization_id = p_organization_id and c.organization_id = p_organization_id
      ))) as words
    from public.products p
    left join public.product_groups g on g.id = p.group_id and g.organization_id = p_organization_id
    left join public.inventory_balances b on b.product_id = p.id and b.organization_id = p_organization_id
    where p.organization_id = p_organization_id
      and p.active
      and p.store_visible
      and (p_price_min is null or p.price >= p_price_min)
      and (p_price_max is null or p.price <= p_price_max)
      and (
        coalesce(cardinality(p_category_ids), 0) = 0
        or p.id in (
          select m.product_id
          from public.product_category_members m
          where m.organization_id = p_organization_id and m.category_id = any (p_category_ids)
        )
      )
  ), matches as (
    -- One row per product and matching part, or one row without a word. strpos, not like: %, _ and \ are plain characters.
    -- Window functions instead of joins from here on: the planner cannot guess these sizes, and a wrong guess takes seconds.
    select v.id, v.card_id, v.variant_position, v.created_at, v.in_stock, t.n, t.step, min(t.step) over (partition by t.n) as best_step
    from visible v
    left join parts t on strpos(v.words, t.part) > 0
  ), counted as (
    select
      m.*,
      case when n is null or step > best_step then 0 when step = 0 then 1 else 0.5 end as points,
      -- Two sizes of one group can match different words. A word they share counts once for the group.
      row_number() over (partition by card_id, n, step) = 1 as first_in_card
    from matches m
  ), scored as (
    select
      id, card_id, variant_position, created_at, in_stock,
      sum(points) as points,
      coalesce(sum(points) filter (where first_in_card), 0) as card_points
    from counted
    group by id, card_id, variant_position, created_at, in_stock
  ), cards as (
    -- The group is shown by a size in stock, and by the one that fits the words best.
    select distinct on (card_id)
      id,
      in_stock,
      max(created_at) over (partition by card_id) as card_created,
      sum(card_points) over (partition by card_id) as points
    from scored
    order by card_id, in_stock desc, scored.points desc, variant_position, id
  )
  select id
  from cards
  where points > 0 or not exists (select 1 from words)
  order by points desc, in_stock desc, card_created desc, id
  limit 24;
$$;

revoke all on function public.instagram_product_search(uuid, text[], uuid[], numeric, numeric) from public, anon, authenticated;
grant execute on function public.instagram_product_search(uuid, text[], uuid[], numeric, numeric) to service_role;
