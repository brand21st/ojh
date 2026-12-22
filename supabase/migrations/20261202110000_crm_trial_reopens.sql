-- Sales agents may reopen an expired (never-paid) trial for 3 or 7 days, once per merchant.
-- crm_reopen_trial does the whole thing in one transaction; the primary key on crm_trial_reopens
-- makes "once per merchant" hold even when two agents click at the same moment.

create table if not exists public.crm_trial_reopens (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  subscription_id uuid references public.subscriptions(id) on delete set null,
  days integer not null,
  granted_by uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now(),
  constraint crm_trial_reopens_days_chk check (days in (3, 7))
);

alter table public.crm_trial_reopens enable row level security;
revoke all on public.crm_trial_reopens from anon, authenticated;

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
     or v_sub.status not in ('EXPIRED', 'CANCELLED')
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
