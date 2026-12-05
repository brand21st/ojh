-- Sales & Support: an expired trial that already booked shipments is a warm win-back lead, not "lost".
-- Its automatic stage becomes 'activated' (the lifecycle badge still says Trial expired).
-- Same view as 20261205120000 except that one stage rule; columns unchanged.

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
    when b.ended and b.has_booked_any then 'activated'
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
