-- AI connector: revenue for any Indian dates, by the same rules as the Analytics page. Read-only and
-- additive. Apply BEFORE deploying the code. One JSON value, so the 1,000-row reply limit cannot drop days.
create or replace function public.ai_connect_revenue(
  p_organization_id uuid,
  p_from date,
  p_to date
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(jsonb_agg(to_jsonb(g)), '[]'::jsonb)
  from (
    select
      (o.created_at at time zone 'Asia/Kolkata')::date as day,
      upper(coalesce(nullif(o.source::text, ''), 'MANUAL')) as source,
      coalesce(o.payment_status::text, '') = 'COD' as cod,
      count(*) as orders,
      coalesce(sum(o.total_amount), 0) as amount
    from public.orders o
    where o.organization_id = p_organization_id
      and o.created_at >= (p_from::timestamp at time zone 'Asia/Kolkata')
      and o.created_at < ((p_to + 1)::timestamp at time zone 'Asia/Kolkata')
      and o.status is distinct from 'CANCELLED'
    group by 1, 2, 3
    order by 1, 2, 3
  ) g;
$$;

revoke all on function public.ai_connect_revenue(uuid, date, date) from public, anon, authenticated;
grant execute on function public.ai_connect_revenue(uuid, date, date) to service_role;
