-- PostBus Sidekick: in-dashboard AI assistant threads, messages, pending actions, tickets.
-- Staging-first. Do not apply to production until approved.
-- Merchants see only their own threads (created_by = auth.uid()) inside orgs they belong to.
-- Tickets and ticket numbers are written only by the API (service_role).

create table if not exists public.sidekick_threads (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid not null references public.profiles(id) on delete cascade,
  title text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_admin_reply_at timestamptz,
  merchant_seen_at timestamptz,
  unique (id, organization_id)
);

create index if not exists sidekick_threads_owner_idx
  on public.sidekick_threads (organization_id, created_by, updated_at desc);

create table if not exists public.sidekick_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  thread_id uuid not null,
  role text not null,
  content jsonb not null default '{}'::jsonb,
  tool_calls jsonb,
  page_context jsonb,
  model text,
  tokens_in integer,
  tokens_out integer,
  created_at timestamptz not null default now(),
  constraint sidekick_messages_role_chk check (role in ('user', 'assistant', 'action', 'admin', 'system')),
  constraint sidekick_messages_thread_org_fk foreign key (thread_id, organization_id)
    references public.sidekick_threads (id, organization_id) on delete cascade
);

create index if not exists sidekick_messages_thread_idx
  on public.sidekick_messages (thread_id, created_at);

create table if not exists public.sidekick_pending_actions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  thread_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  preview jsonb not null default '{}'::jsonb,
  status text not null default 'pending',
  result jsonb,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  constraint sidekick_pending_actions_kind_chk check (kind in (
    'retry_bookings', 'book_ready_orders', 'fix_order_address', 'wallet_recharge', 'create_ticket'
  )),
  constraint sidekick_pending_actions_status_chk check (status in (
    'pending', 'running', 'done', 'failed', 'cancelled', 'expired'
  )),
  constraint sidekick_pending_actions_thread_org_fk foreign key (thread_id, organization_id)
    references public.sidekick_threads (id, organization_id) on delete cascade
);

create index if not exists sidekick_pending_actions_thread_idx
  on public.sidekick_pending_actions (thread_id, status);
create index if not exists sidekick_pending_actions_user_idx
  on public.sidekick_pending_actions (user_id, status, expires_at);

create table if not exists public.sidekick_tickets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  thread_id uuid not null unique,
  public_number text not null unique,
  status text not null default 'open',
  summary text not null default '',
  page_context jsonb,
  assigned_to uuid references public.profiles(id) on delete set null,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  constraint sidekick_tickets_status_chk check (status in ('open', 'waiting_merchant', 'resolved')),
  constraint sidekick_tickets_thread_org_fk foreign key (thread_id, organization_id)
    references public.sidekick_threads (id, organization_id) on delete cascade
);

create index if not exists sidekick_tickets_queue_idx
  on public.sidekick_tickets (status, updated_at desc);
create index if not exists sidekick_tickets_org_idx
  on public.sidekick_tickets (organization_id, created_at desc);

create table if not exists public.sidekick_ticket_counters (
  year integer primary key,
  last_value integer not null default 0
);

-- PBS-YYYY-NNNN, year in IST, global sequence per year. Service role only.
create or replace function public.next_sidekick_ticket_number()
returns text
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  y integer;
  n integer;
begin
  y := extract(year from timezone('Asia/Kolkata', now()))::integer;
  insert into public.sidekick_ticket_counters (year, last_value)
  values (y, 1)
  on conflict (year)
  do update set last_value = public.sidekick_ticket_counters.last_value + 1
  returning last_value into n;
  return 'PBS-' || y::text || '-' || lpad(n::text, 4, '0');
end;
$$;

revoke all on function public.next_sidekick_ticket_number() from public, anon, authenticated;
grant execute on function public.next_sidekick_ticket_number() to service_role;

drop trigger if exists set_sidekick_threads_updated_at on public.sidekick_threads;
create trigger set_sidekick_threads_updated_at
  before update on public.sidekick_threads
  for each row execute function public.set_updated_at();

drop trigger if exists set_sidekick_tickets_updated_at on public.sidekick_tickets;
create trigger set_sidekick_tickets_updated_at
  before update on public.sidekick_tickets
  for each row execute function public.set_updated_at();

alter table public.sidekick_threads enable row level security;
alter table public.sidekick_messages enable row level security;
alter table public.sidekick_pending_actions enable row level security;
alter table public.sidekick_tickets enable row level security;
alter table public.sidekick_ticket_counters enable row level security;

-- Threads: owner inside an org they are an active member of.
drop policy if exists sidekick_threads_select on public.sidekick_threads;
create policy sidekick_threads_select on public.sidekick_threads
  for select using (public.is_org_member(organization_id) and created_by = auth.uid());

drop policy if exists sidekick_threads_insert on public.sidekick_threads;
create policy sidekick_threads_insert on public.sidekick_threads
  for insert with check (public.is_org_member(organization_id) and created_by = auth.uid());

drop policy if exists sidekick_threads_update on public.sidekick_threads;
create policy sidekick_threads_update on public.sidekick_threads
  for update using (public.is_org_member(organization_id) and created_by = auth.uid())
  with check (public.is_org_member(organization_id) and created_by = auth.uid());

-- Messages: visible through the thread owner. The thread subquery is itself under thread RLS.
drop policy if exists sidekick_messages_select on public.sidekick_messages;
create policy sidekick_messages_select on public.sidekick_messages
  for select using (
    public.is_org_member(organization_id)
    and exists (
      select 1 from public.sidekick_threads t
      where t.id = sidekick_messages.thread_id
        and t.organization_id = sidekick_messages.organization_id
        and t.created_by = auth.uid()
    )
  );

drop policy if exists sidekick_messages_insert on public.sidekick_messages;
create policy sidekick_messages_insert on public.sidekick_messages
  for insert with check (
    public.is_org_member(organization_id)
    and exists (
      select 1 from public.sidekick_threads t
      where t.id = sidekick_messages.thread_id
        and t.organization_id = sidekick_messages.organization_id
        and t.created_by = auth.uid()
    )
  );

drop policy if exists sidekick_messages_update on public.sidekick_messages;
create policy sidekick_messages_update on public.sidekick_messages
  for update using (
    public.is_org_member(organization_id)
    and exists (
      select 1 from public.sidekick_threads t
      where t.id = sidekick_messages.thread_id
        and t.organization_id = sidekick_messages.organization_id
        and t.created_by = auth.uid()
    )
  ) with check (
    public.is_org_member(organization_id)
    and exists (
      select 1 from public.sidekick_threads t
      where t.id = sidekick_messages.thread_id
        and t.organization_id = sidekick_messages.organization_id
        and t.created_by = auth.uid()
    )
  );

-- Pending actions: only the user they were proposed to.
drop policy if exists sidekick_pending_actions_select on public.sidekick_pending_actions;
create policy sidekick_pending_actions_select on public.sidekick_pending_actions
  for select using (public.is_org_member(organization_id) and user_id = auth.uid());

drop policy if exists sidekick_pending_actions_insert on public.sidekick_pending_actions;
create policy sidekick_pending_actions_insert on public.sidekick_pending_actions
  for insert with check (
    public.is_org_member(organization_id)
    and user_id = auth.uid()
    and exists (
      select 1 from public.sidekick_threads t
      where t.id = sidekick_pending_actions.thread_id
        and t.organization_id = sidekick_pending_actions.organization_id
        and t.created_by = auth.uid()
    )
  );

drop policy if exists sidekick_pending_actions_update on public.sidekick_pending_actions;
create policy sidekick_pending_actions_update on public.sidekick_pending_actions
  for update using (public.is_org_member(organization_id) and user_id = auth.uid())
  with check (public.is_org_member(organization_id) and user_id = auth.uid());

-- Tickets: thread owner can read. No insert/update policy for authenticated: API (service_role) only.
drop policy if exists sidekick_tickets_select on public.sidekick_tickets;
create policy sidekick_tickets_select on public.sidekick_tickets
  for select using (
    public.is_org_member(organization_id)
    and exists (
      select 1 from public.sidekick_threads t
      where t.id = sidekick_tickets.thread_id
        and t.organization_id = sidekick_tickets.organization_id
        and t.created_by = auth.uid()
    )
  );

-- Ticket counters: no policies; service_role only.

revoke all on table public.sidekick_threads from public, anon, authenticated;
revoke all on table public.sidekick_messages from public, anon, authenticated;
revoke all on table public.sidekick_pending_actions from public, anon, authenticated;
revoke all on table public.sidekick_tickets from public, anon, authenticated;
revoke all on table public.sidekick_ticket_counters from public, anon, authenticated;

grant select, insert, update on table public.sidekick_threads to authenticated;
grant select, insert, update, delete on table public.sidekick_threads to service_role;
grant select, insert, update on table public.sidekick_messages to authenticated;
grant select, insert, update, delete on table public.sidekick_messages to service_role;
grant select, insert, update on table public.sidekick_pending_actions to authenticated;
grant select, insert, update, delete on table public.sidekick_pending_actions to service_role;
grant select on table public.sidekick_tickets to authenticated;
grant select, insert, update, delete on table public.sidekick_tickets to service_role;
grant select, insert, update, delete on table public.sidekick_ticket_counters to service_role;
