-- Sales accounts list: when an expired trial or a churned plan actually ended.
-- Appended last so create or replace keeps the existing admin_crm_accounts columns.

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
  where s.status in ('TRIAL', 'ACTIVE', 'PAST_DUE', 'PAUSED', 'PAYMENT_FAILED')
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
next_fu as (
  select f.organization_id, min(f.due_at) as next_followup_at, count(*)::int as open_followups
  from public.crm_followups f
  where f.status = 'open' and f.organization_id is not null
  group by f.organization_id
)
select
  o.id as organization_id,
  o.name,
  o.slug,
  o.account_status,
  o.created_at,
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
  coalesce(ls.status, lst.status) as subscription_status,
  ls.plan_name,
  ls.billing_cycle,
  coalesce(ls.amount_paise, 0) as amount_paise,
  ls.trial_end,
  ls.current_period_end,
  cp.owner_admin_id,
  coalesce(cp.pipeline_stage, 'new') as pipeline_stage,
  coalesce(cp.priority, 'normal') as priority,
  coalesce(cp.tags, '{}') as tags,
  cp.last_contacted_at,
  nf.next_followup_at,
  coalesce(nf.open_followups, 0) as open_followups,
  coalesce(o.created_at >= now() - interval '14 days', false) as is_new,
  coalesce(coalesce(us.shipments_14d, 0) > 0 or seen.last_active_at >= now() - interval '7 days', false) as is_active,
  coalesce(ls.status = 'ACTIVE' and (ls.razorpay_subscription_id is not null or ls.amount_paise > 0), false) as is_paid,
  coalesce(ls.status = 'TRIAL' and ls.trial_end > now() and ls.trial_end <= now() + interval '3 days', false) as is_trial_ending,
  coalesce(ls.status = 'ACTIVE' and (ls.razorpay_subscription_id is not null or ls.amount_paise > 0)
    and coalesce(us.shipments_14d, 0) = 0, false) as is_at_risk,
  coalesce(ls.status in ('PAST_DUE', 'PAYMENT_FAILED'), false) as is_payment_failed,
  coalesce(ls.subscription_id is null and lst.status in ('CANCELLED', 'EXPIRED') and pe.organization_id is not null, false) as is_churned,
  (pe.organization_id is not null) as ever_paid,
  coalesce(ls.subscription_id is null and lst.status in ('CANCELLED', 'EXPIRED') and pe.organization_id is null, false) as is_trial_expired,
  ow.owner_india_post_contractual,
  ls.current_period_start,
  case
    when ls.subscription_id is null and lst.status in ('CANCELLED', 'EXPIRED') and pe.organization_id is null
      then coalesce(lst.trial_end, lst.current_period_end)
    when ls.subscription_id is null and lst.status in ('CANCELLED', 'EXPIRED') and pe.organization_id is not null
      then coalesce(lst.current_period_end, lst.trial_end)
    else null
  end as expired_at
from public.organizations o
left join owner ow on ow.organization_id = o.id
left join seen on seen.organization_id = o.id
left join usage us on us.organization_id = o.id
left join live_sub ls on ls.organization_id = o.id
left join last_sub lst on lst.organization_id = o.id
left join public.crm_account_profiles cp on cp.organization_id = o.id
left join next_fu nf on nf.organization_id = o.id
left join paid_ever pe on pe.organization_id = o.id;

revoke all on public.admin_crm_accounts from public, anon, authenticated;
grant select on public.admin_crm_accounts to service_role;
