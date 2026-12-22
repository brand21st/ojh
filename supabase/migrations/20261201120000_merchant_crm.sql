-- PostBus Sales & Support CRM (platform admin only).
-- Tracks every merchant account across its lifecycle (signup -> active -> paid -> at risk / churned)
-- plus follow-ups and an activity log for the PostBus team. Not visible to merchants.

-- Per-account CRM fields the team edits by hand.
create table if not exists public.crm_account_profiles (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  owner_admin_id uuid references auth.users(id) on delete set null,
  pipeline_stage text not null default 'new',
  priority text not null default 'normal',
  tags text[] not null default '{}',
  summary text,
  last_contacted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_account_profiles_stage_chk check (pipeline_stage in (
    'new', 'contacted', 'onboarding', 'activated', 'paying', 'at_risk', 'churned', 'lost'
  )),
  constraint crm_account_profiles_priority_chk check (priority in ('low', 'normal', 'high'))
);

create index if not exists crm_account_profiles_owner_idx on public.crm_account_profiles (owner_admin_id);

-- Follow-ups: one task the team must do for an account (or a signup that never created a workspace).
create table if not exists public.crm_followups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  lead_user_id uuid references auth.users(id) on delete cascade,
  team text not null default 'sales',
  kind text not null default 'call',
  reason text not null default 'manual',
  title text not null,
  details text,
  priority text not null default 'normal',
  status text not null default 'open',
  due_at timestamptz not null default now(),
  assigned_to uuid references auth.users(id) on delete set null,
  outcome text,
  auto_key text,
  created_by uuid references auth.users(id) on delete set null,
  completed_by uuid references auth.users(id) on delete set null,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crm_followups_target_chk check (organization_id is not null or lead_user_id is not null),
  constraint crm_followups_team_chk check (team in ('sales', 'support')),
  constraint crm_followups_kind_chk check (kind in ('call', 'whatsapp', 'email', 'meeting', 'task')),
  constraint crm_followups_reason_chk check (reason in (
    'new_signup', 'abandoned_signup', 'onboarding', 'trial_ending', 'payment_failed',
    'inactive_paid', 'renewal', 'support_issue', 'upsell', 'manual'
  )),
  constraint crm_followups_priority_chk check (priority in ('low', 'normal', 'high')),
  constraint crm_followups_status_chk check (status in ('open', 'done', 'cancelled')),
  constraint crm_followups_outcome_len_chk check (outcome is null or char_length(outcome) <= 2000),
  constraint crm_followups_details_len_chk check (details is null or char_length(details) <= 4000)
);

-- Auto follow-ups are created once per rule per account (e.g. 'trial_ending:<subscription id>').
create unique index if not exists crm_followups_auto_key_uidx
  on public.crm_followups (auto_key);
create index if not exists crm_followups_open_due_idx
  on public.crm_followups (due_at) where status = 'open';
create index if not exists crm_followups_org_idx on public.crm_followups (organization_id, created_at desc);
create index if not exists crm_followups_lead_idx on public.crm_followups (lead_user_id, created_at desc);
create index if not exists crm_followups_assignee_idx on public.crm_followups (assigned_to, status, due_at);

-- Activity log: notes, logged calls/messages, follow-up completions, stage changes.
create table if not exists public.crm_activities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  lead_user_id uuid references auth.users(id) on delete cascade,
  followup_id uuid references public.crm_followups(id) on delete set null,
  kind text not null default 'note',
  body text not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint crm_activities_target_chk check (organization_id is not null or lead_user_id is not null),
  constraint crm_activities_kind_chk check (kind in (
    'note', 'call', 'whatsapp', 'email', 'meeting', 'followup_done', 'followup_cancelled', 'stage_change', 'owner_change'
  )),
  constraint crm_activities_body_len_chk check (char_length(body) between 1 and 4000)
);

create index if not exists crm_activities_org_idx on public.crm_activities (organization_id, created_at desc);
create index if not exists crm_activities_lead_idx on public.crm_activities (lead_user_id, created_at desc);

-- Platform admins only. The app uses the service role; these policies keep direct access closed for merchants.
alter table public.crm_account_profiles enable row level security;
alter table public.crm_followups enable row level security;
alter table public.crm_activities enable row level security;

drop policy if exists crm_account_profiles_admin on public.crm_account_profiles;
create policy crm_account_profiles_admin on public.crm_account_profiles
  for all using (public.is_platform_admin()) with check (public.is_platform_admin());
drop policy if exists crm_followups_admin on public.crm_followups;
create policy crm_followups_admin on public.crm_followups
  for all using (public.is_platform_admin()) with check (public.is_platform_admin());
drop policy if exists crm_activities_admin on public.crm_activities;
create policy crm_activities_admin on public.crm_activities
  for all using (public.is_platform_admin()) with check (public.is_platform_admin());

revoke all on public.crm_account_profiles, public.crm_followups, public.crm_activities from anon;

-- One row per workspace with lifecycle flags the Sales & Support pages filter on.
-- Thresholds: new = created in last 14 days; active = shipments in last 14 days or a member seen in last 7 days;
-- trial ending = live trial ending within 3 days; at risk = paid with no shipments in 14 days.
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
    s.razorpay_subscription_id,
    p.name as plan_name
  from public.subscriptions s
  left join public.plans p on p.id = s.plan_id
  where s.status in ('TRIAL', 'ACTIVE', 'PAST_DUE', 'PAUSED', 'PAYMENT_FAILED')
  order by s.organization_id, s.created_at desc
),
last_sub as (
  select distinct on (s.organization_id) s.organization_id, s.status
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
    pr.city as owner_city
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
  coalesce(ls.subscription_id is null and lst.status in ('CANCELLED', 'EXPIRED'), false) as is_churned
from public.organizations o
left join owner ow on ow.organization_id = o.id
left join seen on seen.organization_id = o.id
left join usage us on us.organization_id = o.id
left join live_sub ls on ls.organization_id = o.id
left join last_sub lst on lst.organization_id = o.id
left join public.crm_account_profiles cp on cp.organization_id = o.id
left join next_fu nf on nf.organization_id = o.id;

revoke all on public.admin_crm_accounts from public, anon, authenticated;
grant select on public.admin_crm_accounts to service_role;
