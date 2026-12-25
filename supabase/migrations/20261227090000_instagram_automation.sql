-- Instagram automation: connections, chats, rules, reply counting and clicks. Additive. Apply BEFORE deploying the code.
create table if not exists public.instagram_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  ig_user_id text not null,
  app_scoped_id text,
  username text,
  -- Deleted on disconnect.
  encrypted_token text,
  token_expires_at timestamptz,
  -- Meta renews a token only when it is at least 24 hours old. A new value also means a new token.
  token_issued_at timestamptz,
  status text not null default 'CONNECTED' check (status in ('CONNECTED', 'RECONNECT_NEEDED', 'DISCONNECTED')),
  ai_on boolean not null default false,
  comments_on boolean not null default false,
  stories_on boolean not null default false,
  tone text not null default 'friendly' check (tone in ('friendly', 'professional', 'short')),
  shop_facts text not null default '' check (char_length(shop_facts) <= 2000),
  coupon_ids uuid[] not null default '{}',
  -- Pause for the whole workspace. Null means not paused.
  pause_reason text check (pause_reason in ('credits', 'daily_cap', 'plan')),
  -- Set when Meta slows this account down: send nothing before this time.
  send_after timestamptz,
  -- Slow-downs in a row. Each one makes the next wait longer.
  slow_downs int not null default 0,
  -- Month ('YYYY-MM', India) in which the owner was told the free replies ran out.
  free_notice_month text,
  connected_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One live account per workspace and one live workspace per account. A disconnected account can move.
create unique index if not exists instagram_connections_org_live_idx
  on public.instagram_connections (organization_id) where status <> 'DISCONNECTED';
create unique index if not exists instagram_connections_account_live_idx
  on public.instagram_connections (ig_user_id) where status <> 'DISCONNECTED';

create table if not exists public.instagram_chats (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null references public.instagram_connections(id) on delete cascade,
  customer_igsid text not null,
  username text,
  name text,
  ai_state text not null default 'on' check (ai_state in ('on', 'paused', 'needs_you')),
  -- When ai_state last changed. Null until it does, so 'on' with a time means someone turned AI back on.
  ai_state_at timestamptz,
  window_ends_at timestamptz,
  last_customer_at timestamptz,
  last_seller_at timestamptz,
  last_message_at timestamptz,
  reply_due_at timestamptz,
  -- Time of the oldest customer message that the reply due at reply_due_at has to answer.
  reply_since timestamptz,
  reply_lock_until timestamptz,
  disclosed_at timestamptz,
  -- Answers thrown away in a row, because the customer wrote on while the AI was thinking.
  reply_discards int not null default 0,
  -- AI runs since ai_runs_since, also those whose answer was not sent.
  ai_runs int not null default 0,
  ai_runs_since timestamptz,
  context jsonb not null default '{}'::jsonb,
  unique (connection_id, customer_igsid)
);
create index if not exists instagram_chats_recent_idx on public.instagram_chats (connection_id, last_message_at desc);
create index if not exists instagram_chats_org_idx on public.instagram_chats (organization_id);
create index if not exists instagram_chats_due_idx on public.instagram_chats (reply_due_at) where reply_due_at is not null;
-- For the minute job: chats whose reply run died.
create index if not exists instagram_chats_locked_idx on public.instagram_chats (reply_lock_until) where reply_lock_until is not null;

create table if not exists public.instagram_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  chat_id uuid not null references public.instagram_chats(id) on delete cascade,
  direction text not null check (direction in ('inbound', 'outbound')),
  sender text not null check (sender in ('customer', 'ai', 'rule', 'seller')),
  text text,
  -- What a message without text was. A message with no text, media or cards was unsent.
  media text check (media in ('photo', 'voice', 'other', 'story_mention')),
  cards jsonb,
  ig_message_id text,
  send_status text not null check (send_status in ('received', 'sending', 'sent', 'failed', 'unknown')),
  sent_by uuid references public.profiles(id) on delete set null,
  -- Names the one answer this message belongs to. See the index below.
  send_key text,
  -- For an AI answer: the customer messages it covers, and whether it is charged once it is sent.
  answers uuid[],
  chargeable boolean not null default false,
  created_at timestamptz not null default now(),
  unique (organization_id, ig_message_id)
);
-- The same answer can be sent once only, whatever crashes or runs twice. A send that surely failed may be tried again.
create unique index if not exists instagram_messages_send_key_idx
  on public.instagram_messages (organization_id, send_key) where send_status <> 'failed';
create index if not exists instagram_messages_chat_idx on public.instagram_messages (chat_id, created_at desc);

create table if not exists public.instagram_events (
  id uuid primary key default gen_random_uuid(),
  dedupe_key text not null unique,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null references public.instagram_connections(id) on delete cascade,
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'new' check (status in ('new', 'working', 'done', 'failed')),
  attempts int not null default 0,
  -- For a 'working' event: when it counts as stuck and may be taken again.
  run_after timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists instagram_events_due_idx on public.instagram_events (status, run_after);
create index if not exists instagram_events_org_idx on public.instagram_events (organization_id);
create index if not exists instagram_events_connection_idx on public.instagram_events (connection_id);

create table if not exists public.instagram_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('comment', 'story_reply', 'story_mention')),
  enabled boolean not null default true,
  config jsonb not null default '{}'::jsonb,
  position int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists instagram_rules_org_idx on public.instagram_rules (organization_id, kind, position);

create table if not exists public.instagram_rule_sends (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null,
  person_id text not null,
  target_id text not null,
  sent_at timestamptz not null default now(),
  primary key (organization_id, kind, person_id, target_id)
);

-- One row per automatic reply. The chat link is dropped, not the row, so deleting a chat never gives replies back.
create table if not exists public.instagram_reply_usage (
  key text primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  chat_id uuid references public.instagram_chats(id) on delete set null,
  month text not null,
  day date not null,
  kind text not null check (kind in ('free', 'credit')),
  state text not null default 'reserved' check (state in ('reserved', 'sent', 'released')),
  created_at timestamptz not null default now()
);
create index if not exists instagram_reply_usage_org_idx on public.instagram_reply_usage (organization_id, month, day);
create index if not exists instagram_reply_usage_chat_idx on public.instagram_reply_usage (chat_id, created_at);

-- Free AI replies a month. The row without a workspace applies to everyone who has no row of their own.
create table if not exists public.instagram_free_replies (
  organization_id uuid unique references public.organizations(id) on delete cascade,
  monthly_replies int not null check (monthly_replies >= 0)
);
create unique index if not exists instagram_free_replies_everyone_idx
  on public.instagram_free_replies ((organization_id is null)) where organization_id is null;
insert into public.instagram_free_replies (organization_id, monthly_replies) values (null, 100) on conflict do nothing;

create table if not exists public.instagram_clicks (
  code text primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  chat_id uuid references public.instagram_chats(id) on delete set null,
  product_id uuid references public.products(id) on delete set null,
  tapped_at timestamptz,
  order_id uuid unique references public.orders(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists instagram_clicks_org_idx on public.instagram_clicks (organization_id, created_at);
-- Without these, deleting a chat or a product scans every click.
create index if not exists instagram_clicks_chat_idx on public.instagram_clicks (chat_id);
create index if not exists instagram_clicks_product_idx on public.instagram_clicks (product_id);

-- True for one caller only. Clearing reply_due_at means a message arriving during the reply sets it again.
create or replace function public.instagram_claim_reply(p_chat uuid, p_lock_seconds int)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  update public.instagram_chats
     set reply_due_at = null,
         reply_lock_until = now() + make_interval(secs => p_lock_seconds)
   where id = p_chat
     and reply_due_at <= now()
     and (reply_lock_until is null or reply_lock_until <= now());
  return found;
end;
$$;

-- True while this chat may use the AI again. Counts every run, sent or not, for 24 hours from the first one.
create or replace function public.instagram_count_ai_run(p_org uuid, p_chat uuid, p_max int)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  update public.instagram_chats
     set ai_runs = case when ai_runs_since > now() - interval '24 hours' then ai_runs + 1 else 1 end,
         ai_runs_since = case when ai_runs_since > now() - interval '24 hours' then ai_runs_since else now() end
   where id = p_chat and organization_id = p_org
     and (ai_runs < p_max or ai_runs_since is null or ai_runs_since <= now() - interval '24 hours');
  return found;
end;
$$;

-- Takes due events, including ones stuck in 'working' for 2 minutes. After 5 attempts an event is marked failed.
-- p_id limits it to one event. The new run_after tells one claim from the next.
create or replace function public.instagram_claim_events(p_limit int, p_id uuid default null)
returns setof public.instagram_events
language sql
security invoker
set search_path = public
as $$
  with due as (
    select id
      from public.instagram_events
     where status in ('new', 'working') and run_after <= now()
       and (p_id is null or id = p_id)
     order by run_after
     limit p_limit
     for update skip locked
  ), taken as (
    update public.instagram_events e
       set status = case when e.attempts >= 5 then 'failed' else 'working' end,
           attempts = least(e.attempts + 1, 5),
           run_after = now() + interval '2 minutes'
      from due
     where e.id = due.id
    returning e.*
  )
  select * from taken where status = 'working' order by created_at;
$$;

-- Saves a message and moves its chat along in one step, so a crash cannot leave one without the other.
-- Returns null, and changes nothing, when Instagram's message id or the send key was saved before. Times never move backwards.
create or replace function public.instagram_save_message(
  p_org uuid, p_chat uuid, p_sender text, p_status text, p_at timestamptz, p_text text,
  p_media text default null, p_cards jsonb default null, p_mid text default null, p_sent_by uuid default null,
  p_wait_seconds int default 0, p_send_key text default null, p_answers uuid[] default null, p_chargeable boolean default false
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform 1 from public.instagram_chats where id = p_chat and organization_id = p_org for update;
  if not found then
    raise exception 'instagram_save_message: chat not found';
  end if;

  insert into public.instagram_messages
    (organization_id, chat_id, direction, sender, text, media, cards, ig_message_id, send_status, sent_by, send_key, answers, chargeable, created_at)
  values
    (p_org, p_chat, case when p_sender = 'customer' then 'inbound' else 'outbound' end, p_sender, p_text, p_media,
     p_cards, p_mid, p_status, p_sent_by, p_send_key, p_answers, p_chargeable, p_at)
  on conflict do nothing
  returning id into v_id;
  if v_id is null then
    return null;
  end if;

  update public.instagram_chats set last_message_at = greatest(last_message_at, p_at)
   where id = p_chat and organization_id = p_org;

  if p_sender = 'customer' then
    update public.instagram_chats
       set window_ends_at = greatest(window_ends_at, p_at + interval '24 hours'),
           last_customer_at = greatest(last_customer_at, p_at),
           reply_since = case when reply_due_at is null then p_at else least(reply_since, p_at) end,
           reply_due_at = now() + make_interval(secs => p_wait_seconds)
     where id = p_chat and organization_id = p_org;
  elsif p_sender = 'seller' then
    -- Can arrive late. It answers only what the customer wrote before it, so a newer message keeps its reply time.
    update public.instagram_chats
       set last_seller_at = greatest(last_seller_at, p_at),
           reply_due_at = case when last_customer_at > p_at then reply_due_at end,
           ai_state = 'paused',
           ai_state_at = case when ai_state = 'paused' then greatest(ai_state_at, p_at) else p_at end
     where id = p_chat and organization_id = p_org
       and ai_state <> 'needs_you'
       -- Someone turned AI back on after this message was written. Only a newer message undoes that.
       and not (ai_state = 'on' and coalesce(ai_state_at > p_at, false));
    if not found then
      update public.instagram_chats
         set last_seller_at = greatest(last_seller_at, p_at),
             reply_due_at = case when last_customer_at > p_at then reply_due_at end
       where id = p_chat and organization_id = p_org;
    end if;
  end if;
  return v_id;
end;
$$;

-- True when this person may be sent this rule now. p_hours null means once ever.
create or replace function public.instagram_claim_rule_send(
  p_org uuid, p_kind text, p_person text, p_target text, p_hours int
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into public.instagram_rule_sends as s (organization_id, kind, person_id, target_id)
  values (p_org, p_kind, p_person, p_target)
  on conflict (organization_id, kind, person_id, target_id) do update
     set sent_at = now()
   where s.sent_at <= now() - make_interval(hours => p_hours);
  return found;
end;
$$;

-- FREE and CREDIT have saved a 'reserved' row. The other answers save nothing.
create or replace function public.instagram_reserve_reply(
  p_org uuid, p_chat uuid, p_key text, p_day_cap int, p_chat_cap int, p_now timestamptz default now()
)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_day date := (p_now at time zone 'Asia/Kolkata')::date;
  v_month text := to_char(p_now at time zone 'Asia/Kolkata', 'YYYY-MM');
  -- A reservation this old was abandoned, so it no longer counts.
  v_stale timestamptz := p_now - interval '10 minutes';
  v_free int;
  v_kind text;
begin
  if not exists (select 1 from public.instagram_chats where id = p_chat and organization_id = p_org) then
    raise exception 'instagram_reserve_reply: chat not found';
  end if;

  perform pg_advisory_xact_lock(hashtext('instagram_reserve_reply:' || p_org::text));

  if exists (
    select 1 from public.instagram_reply_usage
     where key = p_key and not (organization_id = p_org and state = 'released')
  ) then
    return 'DUPLICATE';
  end if;

  if (select count(*) from public.instagram_reply_usage
       where organization_id = p_org and month = v_month and day = v_day
         and (state = 'sent' or (state = 'reserved' and created_at > v_stale))) >= p_day_cap then
    return 'DAILY_CAP';
  end if;

  if (select count(*) from public.instagram_reply_usage
       where organization_id = p_org and chat_id = p_chat and created_at > p_now - interval '24 hours'
         and (state = 'sent' or (state = 'reserved' and created_at > v_stale))) >= p_chat_cap then
    return 'CHAT_CAP';
  end if;

  select monthly_replies into v_free
    from public.instagram_free_replies
   where organization_id = p_org or organization_id is null
   order by organization_id nulls last
   limit 1;

  v_kind := case
    when (select count(*) from public.instagram_reply_usage
           where organization_id = p_org and month = v_month and kind = 'free'
             and (state = 'sent' or (state = 'reserved' and created_at > v_stale))) < coalesce(v_free, 0)
    then 'free' else 'credit' end;

  insert into public.instagram_reply_usage (key, organization_id, chat_id, month, day, kind, state, created_at)
  values (p_key, p_org, p_chat, v_month, v_day, v_kind, 'reserved', p_now)
  on conflict (key) do update
     set chat_id = excluded.chat_id, month = excluded.month, day = excluded.day,
         kind = excluded.kind, state = 'reserved', created_at = excluded.created_at
   -- The lock is per workspace, so another workspace may have saved this key since the check above.
   where instagram_reply_usage.organization_id = p_org and instagram_reply_usage.state = 'released';
  if not found then
    return 'DUPLICATE';
  end if;

  return upper(v_kind);
end;
$$;

alter table public.instagram_connections enable row level security;
alter table public.instagram_chats enable row level security;
alter table public.instagram_messages enable row level security;
alter table public.instagram_events enable row level security;
alter table public.instagram_rules enable row level security;
alter table public.instagram_rule_sends enable row level security;
alter table public.instagram_reply_usage enable row level security;
alter table public.instagram_free_replies enable row level security;
alter table public.instagram_clicks enable row level security;
-- Service role only: the server checks the team member's permission on every request.
revoke all on public.instagram_connections, public.instagram_chats, public.instagram_messages, public.instagram_events,
  public.instagram_rules, public.instagram_rule_sends, public.instagram_reply_usage, public.instagram_free_replies,
  public.instagram_clicks from anon, authenticated;
grant all on public.instagram_connections, public.instagram_chats, public.instagram_messages, public.instagram_events,
  public.instagram_rules, public.instagram_rule_sends, public.instagram_reply_usage, public.instagram_free_replies,
  public.instagram_clicks to service_role;

revoke all on function public.instagram_claim_reply(uuid, int) from public, anon, authenticated;
revoke all on function public.instagram_count_ai_run(uuid, uuid, int) from public, anon, authenticated;
revoke all on function public.instagram_claim_events(int, uuid) from public, anon, authenticated;
revoke all on function public.instagram_save_message(uuid, uuid, text, text, timestamptz, text, text, jsonb, text, uuid, int, text, uuid[], boolean) from public, anon, authenticated;
revoke all on function public.instagram_claim_rule_send(uuid, text, text, text, int) from public, anon, authenticated;
revoke all on function public.instagram_reserve_reply(uuid, uuid, text, int, int, timestamptz) from public, anon, authenticated;
grant execute on function public.instagram_claim_reply(uuid, int) to service_role;
grant execute on function public.instagram_count_ai_run(uuid, uuid, int) to service_role;
grant execute on function public.instagram_claim_events(int, uuid) to service_role;
grant execute on function public.instagram_save_message(uuid, uuid, text, text, timestamptz, text, text, jsonb, text, uuid, int, text, uuid[], boolean) to service_role;
grant execute on function public.instagram_claim_rule_send(uuid, text, text, text, int) to service_role;
grant execute on function public.instagram_reserve_reply(uuid, uuid, text, int, int, timestamptz) to service_role;
