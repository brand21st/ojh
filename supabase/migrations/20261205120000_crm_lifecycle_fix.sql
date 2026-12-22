-- Sales & Support: stop showing ended trials as "New".
--   1. A trial whose trial_end has passed counts as ended even if its status was never flipped from TRIAL.
--   2. is_new = joined in the last 14 days AND plan not ended AND not paid (an ended trial is never new).
--   3. pipeline_stage falls back to a stage derived from the lifecycle instead of always 'new'.
--      crm_account_profiles.pipeline_stage becomes nullable: null = automatic, a value = set by the team.
-- New columns are appended last so create or replace keeps the existing admin_crm_accounts columns.

alter table public.crm_account_profiles alter column pipeline_stage drop not null;
alter table public.crm_account_profiles alter column pipeline_stage drop default;
-- Every stored 'new' so far is the old column default, never a choice: hand those accounts to the automatic stage.
update public.crm_account_profiles set pipeline_stage = null where pipeline_stage = 'new';

create or replace view public.admin_crm_accounts as
with live_sub as (
  select distinct on (s.organization_id)
    s.organization_id,
    s.id as subscription_id,
    s.status,
    s.billing_cycle,
    s.amount_paise,
    s.trial_end,
    s.current_period_end,
    s.current_period_start,
    s.razorpay_subscription_id,
    p.name as plan_name
  from public.subscriptions s
  left join public.plans p on p.id = s.plan_id
  where s.status in ('ACTIVE', 'PAST_DUE', 'PAUSED', 'PAYMENT_FAILED')
     or (s.status = 'TRIAL' and (s.trial_end is null or s.trial_end > now()))
  order by s.organization_id, s.created_at desc
),
last_sub as (
  select distinct on (s.organization_id)
    s.organization_id,
    s.status,
    s.trial_end,
    s.current_period_end
  from public.subscriptions s
  order by s.organization_id, s.created_at desc
),
owner as (
  select distinct on (m.organization_id)
    m.organization_id,
    pr.id as owner_user_id,
    pr.full_name as owner_name,
    pr.email as owner_email,
    pr.whatsapp_number as owner_whatsapp,
    pr.city as owner_city,
    pr.india_post_contractual_customer as owner_india_post_contractual
  from public.organization_members m
  join public.profiles pr on pr.id = m.user_id
  where m.role = 'OWNER'
  order by m.organization_id, m.created_at asc
),
seen as (
  select m.organization_id, max(pr.last_active_at) as last_active_at
  from public.organization_members m
  join public.profiles pr on pr.id = m.user_id
  group by m.organization_id
),
usage as (
  select
    u.organization_id,
    coalesce(sum(u.quantity) filter (where u.occurred_at >= now() - interval '14 days'), 0)::int as shipments_14d,
    coalesce(sum(u.quantity), 0)::int as shipments_30d,
    max(u.occurred_at) as last_shipment_at
  from public.usage_events u
  where u.occurred_at >= now() - interval '30 days'
  group by u.organization_id
),
paid_ever as (
  select organization_id from public.payments where status = 'CAPTURED'
  union
  select organization_id from public.subscriptions where razorpay_subscription_id is not null
  union
  select organization_id from public.subscriptions where status <> 'TRIAL' and amount_paise > 0
),
booked as (
  select distinct sh.organization_id
  from public.shipments sh
  where sh.status::text in (
    'BOOKED', 'LABEL_PENDING', 'LABEL_READY', 'MANIFEST_PENDING', 'MANIFEST_READY',
    'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'RTO'
  )
),
next_fu as (
  select f.organization_id, min(f.due_at) as next_followup_at, count(*)::int as open_followups
  from public.crm_followups f
  where f.status = 'open' and f.organization_id is not null
  group by f.organization_id
),
base as (
  select
    o.id, o.name, o.slug, o.account_status, o.created_at,
    ls.subscription_id as ls_id,
    ls.status as ls_status,
    lst.status as lst_status,
    lst.trial_end as lst_trial_end,
    lst.current_period_end as lst_period_end,
    -- No live plan, and the latest plan was cancelled, expired, or a trial whose end date passed.
    coalesce(ls.subscription_id is null and (
      lst.status in ('CANCELLED', 'EXPIRED') or (lst.status = 'TRIAL' and lst.trial_end <= now())
    ), false) as ended,
    coalesce(ls.status = 'ACTIVE' and (ls.razorpay_subscription_id is not null or ls.amount_paise > 0), false) as paid_now,
    (pe.organization_id is not null) as paid_before,
    (bk.organization_id is not null) as has_booked_any
  from public.organizations o
  left join live_sub ls on ls.organization_id = o.id
  left join last_sub lst on lst.organization_id = o.id
  left join paid_ever pe on pe.organization_id = o.id
  left join booked bk on bk.organization_id = o.id
)
select
  b.id as organization_id,
  b.name,
  b.slug,
  b.account_status,
  b.created_at,
  ow.owner_user_id,
  ow.owner_name,
  ow.owner_email,
  ow.owner_whatsapp,
  ow.owner_city,
  seen.last_active_at,
  coalesce(us.shipments_14d, 0) as shipments_14d,
  coalesce(us.shipments_30d, 0) as shipments_30d,
  us.last_shipment_at,
  ls.subscription_id,
  -- A trial past its end date reads EXPIRED here even if billing never flipped the row.
  case when b.ended and b.lst_status = 'TRIAL' then 'EXPIRED' else coalesce(ls.status, b.lst_status) end as subscription_status,
  ls.plan_name,
  ls.billing_cycle,
  coalesce(ls.amount_paise, 0) as amount_paise,
  ls.trial_end,
  ls.current_period_end,
  cp.owner_admin_id,
  coalesce(cp.pipeline_stage, case
    when coalesce(ls.status in ('PAST_DUE', 'PAYMENT_FAILED'), false) then 'at_risk'
    when b.paid_now and coalesce(us.shipments_14d, 0) = 0 then 'at_risk'
    when b.paid_now then 'paying'
    when b.ended and b.paid_before then 'churned'
    when b.ended then 'lost'
    when b.has_booked_any then 'activated'
    when b.created_at < now() - interval '2 days' then 'onboarding'
    else 'new'
  end) as pipeline_stage,
  coalesce(cp.priority, 'normal') as priority,
  coalesce(cp.tags, '{}') as tags,
  cp.last_contacted_at,
  nf.next_followup_at,
  coalesce(nf.open_followups, 0) as open_followups,
  (b.created_at >= now() - interval '14 days' and not b.ended and not b.paid_now) as is_new,
  coalesce(coalesce(us.shipments_14d, 0) > 0 or seen.last_active_at >= now() - interval '7 days', false) as is_active,
  b.paid_now as is_paid,
  coalesce(ls.status = 'TRIAL' and ls.trial_end > now() and ls.trial_end <= now() + interval '3 days', false) as is_trial_ending,
  (b.paid_now and coalesce(us.shipments_14d, 0) = 0) as is_at_risk,
  coalesce(ls.status in ('PAST_DUE', 'PAYMENT_FAILED'), false) as is_payment_failed,
  (b.ended and b.paid_before) as is_churned,
  b.paid_before as ever_paid,
  (b.ended and not b.paid_before) as is_trial_expired,
  ow.owner_india_post_contractual,
  ls.current_period_start,
  case
    when b.ended and not b.paid_before then coalesce(b.lst_trial_end, b.lst_period_end)
    when b.ended then coalesce(b.lst_period_end, b.lst_trial_end)
    else null
  end as expired_at,
  (cp.pipeline_stage is not null) as stage_is_manual,
  coalesce(ls.status = 'TRIAL', false) as is_on_trial,
  b.has_booked_any as has_booked
from base b
left join owner ow on ow.organization_id = b.id
left join seen on seen.organization_id = b.id
left join usage us on us.organization_id = b.id
left join live_sub ls on ls.organization_id = b.id
left join public.crm_account_profiles cp on cp.organization_id = b.id
left join next_fu nf on nf.organization_id = b.id;

revoke all on public.admin_crm_accounts from public, anon, authenticated;
grant select on public.admin_crm_accounts to service_role;

-- Trial reopen must accept the same "expired" the view now shows: a TRIAL row whose end date passed.
-- Identical to 20261202110000 except for that one eligibility condition.
create or replace function public.crm_reopen_trial(p_org uuid, p_days integer, p_actor uuid, p_role text)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_expired boolean;
  v_sub public.subscriptions%rowtype;
  v_end timestamptz;
begin
  if p_days is null or p_days not in (3, 7) then
    raise exception 'BAD_DAYS: trial reopen must be 3 or 7 days';
  end if;

  -- Checked before eligibility: after a reopen the merchant is no longer "expired", and the agent should
  -- hear that the one reopen was already used, not that the merchant is ineligible. The unique insert
  -- below still decides races.
  if exists (select 1 from public.crm_trial_reopens r where r.organization_id = p_org) then
    raise exception 'ALREADY_REOPENED: this merchant already had its one trial reopen';
  end if;

  -- Lock the merchant's latest subscription first, then decide eligibility, so a payment that lands
  -- between the check and the update cannot be overwritten with a short trial.
  select * into v_sub from public.subscriptions s
  where s.organization_id = p_org
  order by s.created_at desc
  limit 1
  for update;
  if not found then
    raise exception 'NO_SUBSCRIPTION: merchant has no subscription to reopen';
  end if;

  select a.is_trial_expired into v_expired from public.admin_crm_accounts a where a.organization_id = p_org;
  if not coalesce(v_expired, false)
     or not (v_sub.status in ('EXPIRED', 'CANCELLED') or (v_sub.status = 'TRIAL' and v_sub.trial_end <= now()))
     or v_sub.razorpay_subscription_id is not null then
    raise exception 'NOT_EXPIRED_TRIAL: only expired, never-paid trials can be reopened';
  end if;

  begin
    insert into public.crm_trial_reopens (organization_id, subscription_id, days, granted_by)
    values (p_org, v_sub.id, p_days, p_actor);
  exception when unique_violation then
    raise exception 'ALREADY_REOPENED: this merchant already had its one trial reopen';
  end;

  v_end := now() + make_interval(days => p_days);

  update public.subscriptions
  set status = 'TRIAL',
      -- billing_usage is keyed on current_period_start: a new start gives the reopened trial a fresh quota
      -- instead of the orders already used in the original trial.
      current_period_start = now(),
      renews_at = v_end,
      trial_end = v_end,
      current_period_end = v_end,
      expires_at = v_end,
      trial_manual_override = true,
      updated_at = now()
  where id = v_sub.id;

  insert into public.subscription_history (organization_id, subscription_id, from_status, to_status, reason, actor, metadata)
  values (p_org, v_sub.id, v_sub.status, 'TRIAL', 'sales_trial_reopen', coalesce(p_actor::text, 'SYSTEM'),
          jsonb_build_object('days', p_days, 'role', p_role));

  insert into public.billing_audit_logs (actor_id, actor_type, action, target_type, target_id, organization_id, metadata)
  values (p_actor, 'USER', 'subscription.trial_reopened', 'subscription', v_sub.id::text, p_org,
          jsonb_build_object('via', 'sales', 'role', p_role, 'days', p_days, 'trial_end', v_end));

  return v_end;
end;
$$;

revoke all on function public.crm_reopen_trial(uuid, integer, uuid, text) from public, anon, authenticated;
grant execute on function public.crm_reopen_trial(uuid, integer, uuid, text) to service_role;
