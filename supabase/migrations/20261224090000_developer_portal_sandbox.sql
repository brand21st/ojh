-- Developer portal: sandbox data for test keys, test/live webhook endpoints, richer request logs.
-- Additive. Apply BEFORE deploying the code that reads these columns.

-- Test-mode orders and shipments. Never joined to orders/shipments, never sent to India Post.
create table if not exists public.merchant_sandbox_objects (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null,
  parent_id uuid references public.merchant_sandbox_objects(id) on delete cascade,
  external_id text,
  status text not null,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint merchant_sandbox_objects_kind_check check (kind in ('order', 'shipment')),
  constraint merchant_sandbox_objects_parent_check check ((kind = 'shipment') = (parent_id is not null))
);

comment on table public.merchant_sandbox_objects is
  'Test-mode Merchant API data created with pb_test_ keys or the developer console. Not real orders.';

create unique index if not exists merchant_sandbox_order_external_uidx
  on public.merchant_sandbox_objects (organization_id, external_id)
  where kind = 'order' and external_id is not null;

-- Two concurrent book calls cannot create two active test shipments for one order.
create unique index if not exists merchant_sandbox_active_shipment_uidx
  on public.merchant_sandbox_objects (parent_id)
  where kind = 'shipment' and status <> 'FAILED';

create index if not exists merchant_sandbox_list_idx
  on public.merchant_sandbox_objects (organization_id, kind, updated_at, id);

create index if not exists merchant_sandbox_parent_idx
  on public.merchant_sandbox_objects (parent_id)
  where parent_id is not null;

alter table public.merchant_sandbox_objects enable row level security;
-- Service role only: every read and write goes through the Merchant API handler.
revoke all on public.merchant_sandbox_objects from anon, authenticated;
grant all on public.merchant_sandbox_objects to service_role;

alter table public.webhook_endpoints
  add column if not exists mode text not null default 'live';
alter table public.webhook_endpoints drop constraint if exists webhook_endpoints_mode_check;
alter table public.webhook_endpoints
  add constraint webhook_endpoints_mode_check check (mode in ('live', 'test'));
comment on column public.webhook_endpoints.mode is
  'live endpoints receive real events; test endpoints receive only sandbox events.';

alter table public.merchant_api_request_logs
  add column if not exists mode text not null default 'live',
  add column if not exists error_code text;
alter table public.merchant_api_request_logs drop constraint if exists merchant_api_request_logs_mode_check;
alter table public.merchant_api_request_logs
  add constraint merchant_api_request_logs_mode_check check (mode in ('live', 'test'));
