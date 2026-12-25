-- The numbers of Instagram campaigns and of the whole account. Additive: one column, a trigger, two indexes and functions.
-- Needs 20261227093000_instagram_stats.sql and 20261227100000_instagram_campaigns.sql. Apply BEFORE deploying the code.
-- Running it twice is safe.
--
-- There are two ways of counting, and no table mixes them:
--   People: who was sent a DM in a period, and what these people did because of it, whenever they did it.
--   By date: what happened in a period.
-- Days are days in India. An order counts by instagram_order_counts. That is a slow test and Postgres may run it on every
-- order of a workspace, so everywhere below the orders are picked first ("as materialized") and tested after.
-- Postgres does not know how long such a list is, and little about a table that just began to fill. So the large steps
-- look up one row at a time by an index that fits exactly. Otherwise a report can take minutes instead of a moment.

-- When the AI last handed this chat to the seller. Stays when the seller takes over. Null for a chat from before this file.
alter table public.instagram_chats add column if not exists needs_you_at timestamptz;

create or replace function public.instagram_note_handover()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.ai_state = 'needs_you' and (tg_op = 'INSERT' or old.ai_state is distinct from new.ai_state) then
    new.needs_you_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists instagram_chats_handover on public.instagram_chats;
create trigger instagram_chats_handover before insert or update of ai_state on public.instagram_chats
  for each row execute function public.instagram_note_handover();

-- Both columns, or Postgres can read all links of the workspace, or all messages, again for each send or chat.
create index if not exists instagram_clicks_org_send_idx on public.instagram_clicks (organization_id, campaign_send_id)
  where campaign_send_id is not null;
create index if not exists instagram_messages_inbound_idx on public.instagram_messages (organization_id, chat_id, created_at)
  where direction = 'inbound';

-- The start of a day in India.
create or replace function public.instagram_day_start(p_day date)
returns timestamptz
language sql
immutable
set search_path = public
as $$ select p_day::timestamp at time zone 'Asia/Kolkata' $$;

-- The people steps of these campaigns, for the DMs of a period. One row per
-- campaign, where media_id is null, and one per post of it. A person with several DMs counts once in each row.
-- Someone who answered or tapped got the DM, also when Instagram never confirmed it. So no step is larger than the one before.
create or replace function public.instagram_campaign_funnels(p_org uuid, p_campaigns uuid[], p_since timestamptz, p_until timestamptz)
returns table (
  campaign_id uuid, media_id text,
  dmed bigint, not_confirmed bigint, answered bigint, tapped bigint, ordered bigint, orders bigint, sales numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  -- One row per link that was opened, or per send without one. An order hangs on one link only.
  with placed as materialized (
    select s.campaign_id, s.media_id, s.person_key, s.state = 'sent' as sent, s.answered_at is not null as answered,
           c.code is not null as tapped, o.id as order_id, o.total_amount
      from public.instagram_campaign_sends s
      left join public.instagram_clicks c on c.campaign_send_id = s.id and c.organization_id = p_org and c.tapped_at is not null
      left join public.orders o on o.id = c.order_id and o.organization_id = p_org
     where s.organization_id = p_org and s.campaign_id = any(p_campaigns)
       -- The others got no DM, and their person_key is not the person's.
       and s.state in ('sent', 'unknown') and s.created_at >= p_since and s.created_at < p_until
  ), results as materialized (
    select p.*, p.order_id is not null and public.instagram_order_counts(p_org, p.order_id) as counts from placed p
  ), people as (
    select r.campaign_id, r.media_id, bool_or(r.sent or r.answered or r.tapped) as got_it, bool_or(r.answered) as answered, bool_or(r.tapped) as tapped,
           count(*) filter (where r.counts) as orders, coalesce(sum(r.total_amount) filter (where r.counts), 0) as sales
      from results r
     group by grouping sets ((r.campaign_id, r.person_key), (r.campaign_id, r.media_id, r.person_key))
  )
  select p.campaign_id, p.media_id,
         count(*) filter (where p.got_it), count(*) filter (where not p.got_it), count(*) filter (where p.answered),
         count(*) filter (where p.tapped), count(*) filter (where p.orders > 0), sum(p.orders)::bigint, sum(p.sales)
    from people p
   group by p.campaign_id, p.media_id;
$$;

create or replace function public.instagram_funnel_json(
  p_dmed bigint, p_not_confirmed bigint, p_answered bigint, p_tapped bigint, p_ordered bigint, p_orders bigint, p_sales numeric
)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'dmed', coalesce(p_dmed, 0), 'notConfirmed', coalesce(p_not_confirmed, 0), 'answered', coalesce(p_answered, 0),
    'tapped', coalesce(p_tapped, 0), 'ordered', coalesce(p_ordered, 0), 'orders', coalesce(p_orders, 0), 'sales', coalesce(p_sales, 0));
$$;

-- noProducts: comments of the last 7 days that got no DM because no product was left. failed: those whose DM was refused,
-- waited too long, or failed again and again.
create or replace function public.instagram_campaign_json(c public.instagram_campaigns, p_now timestamptz)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select jsonb_build_object(
    'id', c.id, 'connectionId', c.connection_id, 'name', c.name,
    'posts', case when c.all_posts then '"all"'::jsonb else to_jsonb(c.post_ids) end,
    'launchedAt', c.launched_at, 'startsAt', c.starts_at, 'endsAt', c.ends_at, 'pausedAt', c.paused_at,
    'archivedAt', c.archived_at, 'createdAt', c.created_at)
    || (select jsonb_build_object(
          'noProducts', jsonb_build_object('count', count(*) filter (where s.state = 'no_products'), 'lastAt', max(s.created_at) filter (where s.state = 'no_products')),
          'failed', jsonb_build_object('count', count(*) filter (where s.state = 'failed'), 'lastAt', max(s.created_at) filter (where s.state = 'failed')))
          from public.instagram_campaign_sends s
         where s.organization_id = c.organization_id and s.campaign_id = c.id and s.state in ('no_products', 'failed') and s.created_at > p_now - interval '7 days');
$$;

-- What a post looks like and Instagram's numbers for it: of each number the newest that is known, which can be from
-- different days. Null when there never was one.
create or replace function public.instagram_post_json(p_org uuid, p_connection uuid, p_media text)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select jsonb_build_object(
      'id', p_media, 'permalink', p.permalink, 'thumbnailUrl', p.thumbnail_url, 'caption', p.caption,
      'isReel', coalesce(p.is_reel, false), 'postedAt', p.posted_at, 'missingAt', p.missing_at,
      'whyMissing', case when n.insights_allowed then 'not_available_yet' else 'not_shared' end)
    || (select jsonb_build_object(
          'views', (array_agg(d.views order by d.day desc) filter (where d.views is not null))[1],
          'reach', (array_agg(d.reach order by d.day desc) filter (where d.reach is not null))[1],
          'likes', (array_agg(d.likes order by d.day desc) filter (where d.likes is not null))[1],
          'comments', (array_agg(d.comments order by d.day desc) filter (where d.comments is not null))[1],
          'saves', (array_agg(d.saves order by d.day desc) filter (where d.saves is not null))[1],
          'shares', (array_agg(d.shares order by d.day desc) filter (where d.shares is not null))[1])
          from public.instagram_post_numbers d
         where d.connection_id = p_connection and d.media_id = p_media and d.organization_id = p_org)
    from public.instagram_connections n
    left join public.instagram_posts p on p.connection_id = n.id and p.media_id = p_media and p.organization_id = p_org
   where n.id = p_connection and n.organization_id = p_org;
$$;

-- Every campaign that is not archived, or with p_archived only those that are, the newest first, with the people steps of its whole life.
create or replace function public.instagram_campaign_list(p_org uuid, p_archived boolean, p_now timestamptz)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(jsonb_agg(
      public.instagram_campaign_json(c, p_now)
        || public.instagram_funnel_json(f.dmed, f.not_confirmed, f.answered, f.tapped, f.ordered, f.orders, f.sales)
      order by c.created_at desc, c.id), '[]'::jsonb)
    from public.instagram_campaigns c
    left join public.instagram_campaign_funnels(
      p_org, array(select id from public.instagram_campaigns where organization_id = p_org and (archived_at is not null) = p_archived), '-infinity', 'infinity'
    ) f on f.campaign_id = c.id and f.media_id is null
   where c.organization_id = p_org and (c.archived_at is not null) = p_archived;
$$;

-- One campaign. Null when it is not this workspace's. Without p_from and p_to: its whole life.
-- funnel, posts and products are about the people sent a DM in the period. days is by date.
create or replace function public.instagram_campaign_report(p_org uuid, p_campaign uuid, p_from date, p_to date, p_now timestamptz)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with campaign as (
    select * from public.instagram_campaigns where id = p_campaign and organization_id = p_org
  ), period as (
    select coalesce(public.instagram_day_start(p_from), '-infinity') as since, coalesce(public.instagram_day_start(p_to + 1), 'infinity') as until,
           (p_now at time zone 'Asia/Kolkata')::date as today
  ), funnels as materialized (
    select f.* from period, public.instagram_campaign_funnels(p_org, array[p_campaign], period.since, period.until) f
  ), placed as materialized (
    -- One row per link, or per send without one.
    select s.id as send_id, s.created_at as sent_at, s.created_at >= since and s.created_at < until as in_period,
           bool_or(s.state = 'sent' or s.answered_at is not null or c.tapped_at is not null) over (partition by s.id) as got_it,
           row_number() over (partition by s.id) = 1 as is_first,
           c.code, c.product_id, c.tapped_at, o.id as order_id, o.created_at as ordered_at, o.total_amount
      from period
      cross join public.instagram_campaign_sends s
      left join public.instagram_clicks c on c.campaign_send_id = s.id and c.organization_id = p_org
      left join public.orders o on o.id = c.order_id and o.organization_id = p_org and c.tapped_at is not null
     where s.organization_id = p_org and s.campaign_id = p_campaign and s.state in ('sent', 'unknown')
  ), results as materialized (
    select p.*, p.order_id is not null and public.instagram_order_counts(p_org, p.order_id) as counts from placed p where p.got_it
  ), moments as (
    select (sent_at at time zone 'Asia/Kolkata')::date as day, 1 as dms, 0 as taps, 0 as orders from results where is_first
    union all
    select (tapped_at at time zone 'Asia/Kolkata')::date, 0, 1, 0 from results where tapped_at is not null
    union all
    select (ordered_at at time zone 'Asia/Kolkata')::date, 0, 0, 1 from results where counts
  ), busy as (
    select day, sum(dms) as dms, sum(taps) as taps, sum(orders) as orders from moments group by day
  ), shown as (
    -- Without a period: from the start or the first DM, to the last thing that happened or, while it runs, today.
    select coalesce(p_from, least((select min(day) from busy), (greatest(c.launched_at, c.starts_at) at time zone 'Asia/Kolkata')::date)) as first,
           least(today, coalesce(p_to, greatest((select max(day) from busy), (least(p_now, c.ends_at, c.archived_at) at time zone 'Asia/Kolkata')::date))) as last
      from campaign c, period
     where p_from is not null or c.launched_at is not null
  ), days as (
    select shown.first + n as day from shown, generate_series(0, shown.last - shown.first) n
  ), sold as (
    select product_id, count(tapped_at) as taps, count(*) filter (where counts) as orders, coalesce(sum(total_amount) filter (where counts), 0) as sales
      from results where in_period and code is not null group by product_id
  ), posts as (
    select unnest(post_ids) as media_id from campaign union select media_id from funnels where media_id is not null
  )
  select jsonb_build_object(
    'funnel', coalesce(
      (select public.instagram_funnel_json(f.dmed, f.not_confirmed, f.answered, f.tapped, f.ordered, f.orders, f.sales) from funnels f where f.media_id is null),
      public.instagram_funnel_json(0, 0, 0, 0, 0, 0, 0)),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'dms', coalesce(b.dms, 0), 'taps', coalesce(b.taps, 0), 'orders', coalesce(b.orders, 0)) order by d.day), '[]'::jsonb)
               from days d left join busy b on b.day = d.day),
    'posts', (select coalesce(jsonb_agg(
                  public.instagram_post_json(p_org, campaign.connection_id, p.media_id)
                    || public.instagram_funnel_json(f.dmed, f.not_confirmed, f.answered, f.tapped, f.ordered, f.orders, f.sales)
                  order by coalesce(f.sales, 0) desc, coalesce(f.orders, 0) desc, coalesce(f.tapped, 0) desc, coalesce(f.dmed, 0) desc, p.media_id), '[]'::jsonb)
                from posts p left join funnels f on f.media_id = p.media_id),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'taps', s.taps, 'orders', s.orders, 'sales', s.sales)
                    order by s.sales desc, s.orders desc, s.taps desc, p.name, p.id), '[]'::jsonb)
                   from sold s left join public.products p on p.id = s.product_id and p.organization_id = p_org)
  ) from campaign;
$$;

-- The last p_days days in India, today included, up to p_now. "before" is this stretch of time moved back by p_days. All by date. "now" is the same as
-- instagram_stats. The campaigns, and the posts, add up to the campaigns' part of it; the products to all taps, orders and sales.
create or replace function public.instagram_account_report(p_org uuid, p_days int, p_now timestamptz)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with period as (
    select public.instagram_day_start(today - (p_days - 1)) as since, public.instagram_day_start(today - (2 * p_days - 1)) as before,
           p_now - make_interval(hours => 24 * p_days) as before_end
      from (select (p_now at time zone 'Asia/Kolkata')::date as today) t
  ), taps as materialized (
    select c.tapped_at >= since as is_now, c.tapped_at < before_end as is_before, c.campaign_send_id as send_id, c.product_id
      from period, public.instagram_clicks c
     where c.organization_id = p_org and c.tapped_at >= before
  ), placed as materialized (
    select o.created_at >= since as is_now, o.created_at < before_end as is_before, c.campaign_send_id as send_id, c.product_id, o.id, o.total_amount
      from period
      join public.instagram_clicks c
        -- An order is attached at most 7 days after its link was opened. A later opening only moves this forward.
        on c.organization_id = p_org and c.order_id is not null and c.last_opened_at > before - interval '7 days'
      join public.orders o on o.id = c.order_id and o.organization_id = p_org and o.created_at >= before
  ), bought as materialized (
    select * from placed where public.instagram_order_counts(p_org, id)
  ), chats as materialized (
    -- last_customer_at is the newest message from the customer. Who wrote again since may have written before, too.
    select c.last_customer_at >= since as is_now,
           c.last_customer_at < before_end or exists (
             select 1 from public.instagram_messages m
              where m.chat_id = c.id and m.organization_id = p_org and m.direction = 'inbound' and m.created_at >= before and m.created_at < before_end
           ) as is_before
      from period, public.instagram_chats c
     where c.organization_id = p_org and c.last_customer_at >= before
  ), campaign_chats as (
    -- As for links: what a customer writes within 7 days of a campaign's DM belongs to the newest such DM.
    select distinct on (s.chat_id) s.campaign_id, s.connection_id, s.media_id
      from period, public.instagram_campaign_sends s
     where s.organization_id = p_org and s.created_at > since - interval '7 days' and s.chat_id is not null and s.state in ('sent', 'unknown')
       and exists (
         select 1 from public.instagram_messages m
          where m.chat_id = s.chat_id and m.organization_id = p_org and m.direction = 'inbound'
            and m.created_at >= since and m.created_at > s.created_at and m.created_at < s.created_at + interval '7 days'
         -- Keeps this a lookup for each DM.
         offset 0)
     order by s.chat_id, s.created_at desc, s.id
  ), sent as (
    select s.campaign_id, s.connection_id, s.media_id
      from period, public.instagram_campaign_sends s
     where s.organization_id = p_org and s.created_at >= since and s.state in ('sent', 'unknown')
       and (s.state = 'sent' or s.answered_at is not null
         or exists (select 1 from public.instagram_clicks c where c.campaign_send_id = s.id and c.organization_id = p_org and c.tapped_at is not null))
  ), earned as (
    select send_id, 1 as taps, 0 as orders, 0::numeric as sales from taps where is_now and send_id is not null
    union all select send_id, 0, 1, total_amount from bought where is_now and send_id is not null
  ), moments as (
    select campaign_id, connection_id, media_id, 1 as dms, 0 as chats, 0 as taps, 0 as orders, 0::numeric as sales from sent
    union all select campaign_id, connection_id, media_id, 0, 1, 0, 0, 0 from campaign_chats
    union all
    select s.campaign_id, s.connection_id, s.media_id, 0, 0, e.taps, e.orders, e.sales
      from earned e
      cross join lateral (
        -- Keeps this a lookup for each row.
        select x.campaign_id, x.connection_id, x.media_id from public.instagram_campaign_sends x
         where x.id = e.send_id and x.organization_id = p_org offset 0
      ) s
  ), by_post as materialized (
    select campaign_id, connection_id, media_id, sum(dms) as dms, sum(chats) as chats, sum(taps) as taps, sum(orders) as orders, sum(sales) as sales
      from moments group by campaign_id, connection_id, media_id
  ), campaigns as (
    select campaign_id, sum(dms) as dms, sum(chats) as chats, sum(taps) as taps, sum(orders) as orders, sum(sales) as sales from by_post group by campaign_id
  ), posts as (
    select connection_id, media_id, sum(dms) as dms, sum(chats) as chats, sum(taps) as taps, sum(orders) as orders, sum(sales) as sales
      from by_post group by connection_id, media_id
  ), products as (
    select product_id, sum(taps) as taps, sum(orders) as orders, sum(sales) as sales
      from (
        select product_id, 1 as taps, 0 as orders, 0::numeric as sales from taps where is_now
        union all select product_id, 0, 1, total_amount from bought where is_now
      ) x
     group by product_id
  ), totals as (
    select (select count(*) filter (where is_now) from chats) as chats, (select count(*) filter (where is_now) from taps) as taps,
           (select count(*) filter (where is_now) from bought) as orders, (select coalesce(sum(total_amount) filter (where is_now), 0) from bought) as sales,
           coalesce(sum(p.chats), 0) as campaign_chats, coalesce(sum(p.taps), 0) as campaign_taps,
           coalesce(sum(p.orders), 0) as campaign_orders, coalesce(sum(p.sales), 0) as campaign_sales
      from by_post p
  )
  select jsonb_build_object(
    'now', jsonb_build_object('chats', t.chats, 'taps', t.taps, 'orders', t.orders, 'sales', t.sales),
    'before', jsonb_build_object(
      'chats', (select count(*) filter (where is_before) from chats), 'taps', (select count(*) filter (where is_before) from taps),
      'orders', (select count(*) filter (where is_before) from bought), 'sales', (select coalesce(sum(total_amount) filter (where is_before), 0) from bought)),
    'bySource', jsonb_build_object(
      'campaigns', jsonb_build_object('chats', t.campaign_chats, 'taps', t.campaign_taps, 'orders', t.campaign_orders, 'sales', t.campaign_sales),
      'chats', jsonb_build_object('chats', t.chats - t.campaign_chats, 'taps', t.taps - t.campaign_taps, 'orders', t.orders - t.campaign_orders, 'sales', t.sales - t.campaign_sales)),
    'campaigns', (select coalesce(jsonb_agg(
        public.instagram_campaign_json(c, p_now) || jsonb_build_object('dms', x.dms, 'chats', x.chats, 'taps', x.taps, 'orders', x.orders, 'sales', x.sales)
        order by x.sales desc, x.orders desc, x.taps desc, x.dms desc, c.created_at desc, c.id), '[]'::jsonb)
      from campaigns x join public.instagram_campaigns c on c.id = x.campaign_id and c.organization_id = p_org),
    'posts', (select coalesce(jsonb_agg(
        public.instagram_post_json(p_org, x.connection_id, x.media_id) || jsonb_build_object('dms', x.dms, 'chats', x.chats, 'taps', x.taps, 'orders', x.orders, 'sales', x.sales)
        order by x.sales desc, x.orders desc, x.taps desc, x.dms desc, x.media_id), '[]'::jsonb)
      from posts x),
    'products', (select coalesce(jsonb_agg(
        jsonb_build_object('id', p.id, 'name', p.name, 'taps', x.taps, 'orders', x.orders, 'sales', x.sales)
        order by x.sales desc, x.orders desc, x.taps desc, p.name, p.id), '[]'::jsonb)
      from products x left join public.products p on p.id = x.product_id and p.organization_id = p_org),
    'ai', jsonb_build_object(
      -- One row per answer that the AI wrote: its cards and the fixed lines are not chargeable.
      'replies', (select count(*) from period, public.instagram_messages m
                   where m.organization_id = p_org and m.created_at >= since and m.sender = 'ai' and m.send_status = 'sent' and m.chargeable),
      'handedOver', (select count(*) from period, public.instagram_chats c where c.organization_id = p_org and c.needs_you_at >= since))
  ) from totals t;
$$;

revoke all on function public.instagram_note_handover() from public, anon, authenticated;
revoke all on function public.instagram_day_start(date) from public, anon, authenticated;
grant execute on function public.instagram_day_start(date) to service_role;
revoke all on function public.instagram_campaign_funnels(uuid, uuid[], timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.instagram_campaign_funnels(uuid, uuid[], timestamptz, timestamptz) to service_role;
revoke all on function public.instagram_funnel_json(bigint, bigint, bigint, bigint, bigint, bigint, numeric) from public, anon, authenticated;
grant execute on function public.instagram_funnel_json(bigint, bigint, bigint, bigint, bigint, bigint, numeric) to service_role;
revoke all on function public.instagram_campaign_json(public.instagram_campaigns, timestamptz) from public, anon, authenticated;
grant execute on function public.instagram_campaign_json(public.instagram_campaigns, timestamptz) to service_role;
revoke all on function public.instagram_post_json(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.instagram_post_json(uuid, uuid, text) to service_role;
revoke all on function public.instagram_campaign_list(uuid, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.instagram_campaign_list(uuid, boolean, timestamptz) to service_role;
revoke all on function public.instagram_campaign_report(uuid, uuid, date, date, timestamptz) from public, anon, authenticated;
grant execute on function public.instagram_campaign_report(uuid, uuid, date, date, timestamptz) to service_role;
revoke all on function public.instagram_account_report(uuid, int, timestamptz) from public, anon, authenticated;
grant execute on function public.instagram_account_report(uuid, int, timestamptz) to service_role;
