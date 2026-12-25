-- Plan limits are per month, but a yearly plan's paid period is a whole year, so it got one month's
-- orders for all twelve. Yearly plans now count each month on its own row. Other plans are unchanged.

-- The month of a paid period that contains p_today. Always counted from the first day, so a plan
-- that starts on the 31st goes 31 Jan, 28 Feb, 31 Mar. Never runs past the end of the period.
create or replace function public.billing_usage_month(
  p_start date,
  p_end date,
  p_today date,
  out window_start date,
  out window_end date
)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_day date := greatest(p_start, least(p_today, p_end - 1));
  v_months integer := (extract(year from v_day) - extract(year from p_start)) * 12
    + extract(month from v_day) - extract(month from p_start);
begin
  if (p_start + make_interval(months => v_months))::date > v_day then
    v_months := v_months - 1;
  end if;
  window_start := (p_start + make_interval(months => v_months))::date;
  window_end := least((p_start + make_interval(months => v_months + 1))::date, greatest(p_end, p_start));
end;
$$;

revoke all on function public.billing_usage_month(date, date, date) from public, anon, authenticated;

create or replace function public.ensure_billing_period(p_org uuid)
returns public.billing_usage
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sub public.subscriptions;
  v_usage public.billing_usage;
  v_start date;
  v_end date;
  v_limit integer;
begin
  select * into v_sub
  from public.subscriptions
  where organization_id = p_org
    and status in ('TRIAL', 'ACTIVE', 'PAST_DUE', 'PAUSED', 'PAYMENT_FAILED')
  order by created_at desc
  limit 1;

  if v_sub.id is null then
    raise exception 'NO_ACTIVE_SUBSCRIPTION';
  end if;

  v_start := coalesce(v_sub.current_period_start::date, current_date);
  v_end := coalesce(v_sub.current_period_end::date, (v_start + interval '1 month')::date);
  if v_sub.billing_cycle = 'yearly' then
    select window_start, window_end into v_start, v_end
    from public.billing_usage_month(v_start, v_end, current_date);
  end if;
  v_limit := v_sub.order_limit;
  if v_limit is null then
    select monthly_order_limit into v_limit from public.plans where id = v_sub.plan_id;
  end if;

  insert into public.billing_usage (
    organization_id, subscription_id, period_start, period_end, orders_used, order_limit
  ) values (
    p_org, v_sub.id, v_start, v_end, 0, v_limit
  )
  on conflict (organization_id, period_start)
  do update set
    subscription_id = excluded.subscription_id,
    period_end = excluded.period_end,
    order_limit = excluded.order_limit
  returning * into v_usage;

  return v_usage;
end;
$$;
