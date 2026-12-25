-- Razorpay autopay (UPI Autopay or card) for monthly plans.
-- The mandate is kept apart from razorpay_subscription_id, which is only set once Razorpay has
-- collected a payment, so a trial with autopay is still counted as a trial. Additive only.
-- Writes stay service_role only, like the rest of the table.
alter table public.subscriptions
  add column if not exists autopay_subscription_id text,
  add column if not exists autopay_status text,
  add column if not exists autopay_plan_id uuid references public.plans(id),
  add column if not exists autopay_amount_paise bigint,
  add column if not exists autopay_start_at timestamptz;

alter table public.subscriptions drop constraint if exists subscriptions_autopay_status_check;
alter table public.subscriptions
  add constraint subscriptions_autopay_status_check
  check (autopay_status is null or autopay_status in ('created', 'authenticated', 'active', 'pending', 'halted', 'paused'));

create unique index if not exists subscriptions_autopay_subscription_id_uidx
  on public.subscriptions (autopay_subscription_id)
  where autopay_subscription_id is not null;

comment on column public.subscriptions.autopay_start_at is
  'When Razorpay takes the first autopay payment. Access continues for a short grace after it; see modules/billing/autopay-state.ts.';
