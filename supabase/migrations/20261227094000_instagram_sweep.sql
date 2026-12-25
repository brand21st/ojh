-- The minute job, clean-up of old chats, and deletion requests from Meta. Additive. Needs
-- 20261227090000_instagram_automation.sql. Apply BEFORE deploying the code.

-- For a chat whose first message was never saved: it has no other time to count 180 days from.
alter table public.instagram_chats add column if not exists created_at timestamptz not null default now();
-- Set when the owner asked Meta to delete the data. The minute job then finishes the deletion, unless a new login clears it first.
alter table public.instagram_connections add column if not exists deletion_code text;
-- When the owner last logged in. Unlike token_issued_at it does not move when the token is renewed, and stays after a
-- disconnect. A request from Meta that is older does not touch this login.
alter table public.instagram_connections add column if not exists login_at timestamptz;

create index if not exists instagram_chats_quiet_idx on public.instagram_chats ((coalesce(last_message_at, created_at)));
create index if not exists instagram_events_created_idx on public.instagram_events (created_at);
create index if not exists instagram_reply_usage_open_idx on public.instagram_reply_usage (created_at) where state = 'reserved';
create index if not exists instagram_connections_deletion_idx on public.instagram_connections (deletion_code) where deletion_code is not null;

-- What the public status page may say about a request. Holds nothing about the person.
create table if not exists public.instagram_deletions (
  code text primary key,
  -- Connections the request was about, and how many of them are gone. A new login in between keeps its connection.
  accounts int not null,
  deleted int not null default 0,
  created_at timestamptz not null default now()
);

-- When each slower part of the minute job last started. Shared by all servers.
create table if not exists public.instagram_jobs (
  name text primary key,
  started_at timestamptz not null default now(),
  -- Where a run that ran out of time stopped. Empty when it reached the end.
  position text
);
alter table public.instagram_jobs add column if not exists position text;

-- True for one caller per period.
create or replace function public.instagram_claim_job(p_name text, p_every_seconds int)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into public.instagram_jobs as j (name) values (p_name)
  on conflict (name) do update set started_at = now()
   where j.started_at <= now() - make_interval(secs => p_every_seconds);
  return found;
end;
$$;

-- Chats to answer now: the reply is due, or the run that held the chat died. Oldest first. Chats whose
-- 24-hour window has ended stop waiting, so they never come back here. Accounts that Instagram slowed down wait.
create or replace function public.instagram_waiting_chats(p_limit int)
returns table (chat_id uuid)
language plpgsql
security invoker
set search_path = public
as $$
begin
  update public.instagram_chats
     set reply_due_at = null, reply_lock_until = null
   where (reply_due_at is not null or reply_lock_until is not null)
     and (reply_lock_until is null or reply_lock_until <= now())
     and coalesce(window_ends_at, '-infinity') <= now();

  return query
    select c.id
      from public.instagram_chats c
      join public.instagram_connections n on n.id = c.connection_id
     where c.window_ends_at > now()
       and (n.send_after is null or n.send_after <= now())
       and (c.reply_lock_until is null or c.reply_lock_until <= now())
       and (c.reply_due_at <= now() or (c.reply_due_at is null and c.reply_lock_until is not null))
     order by coalesce(c.reply_due_at, c.reply_lock_until)
     limit p_limit;
end;
$$;

-- Credits still held although no reply is open for them: the request for the credit arrived after the reply was given
-- back. In pages after p_after, so credits that cannot be given back do not hide the others.
create or replace function public.instagram_stray_credits(p_limit int, p_after uuid)
returns table (id uuid, organization_id uuid, credit_key text)
language plpgsql
security invoker
set search_path = public
as $$
begin
  return query
    select l.id, l.organization_id, l.idempotency_key
      from public.ai_credit_ledger l
     where l.reason_code = 'AI_INSTAGRAM_REPLY'
       and l.status = 'RESERVED'
       and l.created_at < now() - interval '10 minutes'
       and l.id > p_after
       and not exists (
         select 1 from public.instagram_reply_usage u
          where u.organization_id = l.organization_id
            and u.state <> 'released'
            and l.idempotency_key =
              'instagram:' || u.key || ':' || floor(extract(epoch from u.created_at) * 1000)::bigint::text
       )
     order by l.id
     limit p_limit;
end;
$$;

-- Received events, with what they say, after 7 days. Meta repeats an event for 36 hours at most.
create or replace function public.instagram_delete_old_events(p_limit int)
returns int
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count int;
begin
  delete from public.instagram_events
   where id in (
     select id from public.instagram_events
      where created_at < now() - interval '7 days'
      order by created_at limit p_limit for update skip locked
   );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Chats without a message for 180 days, or with p_connection every chat of that account. Their messages go too, and
-- the notices that name the customer. Clicks and counted replies stay and only lose their link to the chat.
create or replace function public.instagram_delete_chats(p_limit int, p_connection uuid default null)
returns int
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_ids uuid[];
begin
  if p_connection is null then
    select array_agg(q.id) into v_ids from (
      select id from public.instagram_chats
       where coalesce(last_message_at, created_at) < now() - interval '180 days'
       order by coalesce(last_message_at, created_at) limit p_limit for update skip locked
    ) q;
  else
    select array_agg(q.id) into v_ids from (
      select id from public.instagram_chats where connection_id = p_connection limit p_limit for update skip locked
    ) q;
  end if;
  if v_ids is null then
    return 0;
  end if;

  delete from public.notifications n
   using public.instagram_chats c
   where c.id = any(v_ids)
     and n.organization_id = c.organization_id
     and n.entity_type = 'instagram_chat'
     and n.entity_id = c.id;
  delete from public.instagram_chats where id = any(v_ids);
  return cardinality(v_ids);
end;
$$;

-- Takes on a deletion request in one step, before anything slow: marks every connection of the account whose last login
-- was before p_before, and saves the request. A repeat that comes while the first one still runs joins it.
create or replace function public.instagram_start_deletion(p_app_scoped_id text, p_before timestamptz, p_code text)
returns table (request_code text, found_accounts int)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_ids uuid[];
  v_code text;
  v_new int;
begin
  select array_agg(q.id), max(q.deletion_code) into v_ids, v_code from (
    select id, deletion_code from public.instagram_connections
     where app_scoped_id = p_app_scoped_id and (login_at is null or login_at < p_before)
     order by id for update
  ) q;
  v_code := coalesce(v_code, p_code);
  update public.instagram_connections
     set deletion_code = v_code, ai_on = false, comments_on = false, stories_on = false, updated_at = now()
   where id = any(v_ids) and deletion_code is null;
  get diagnostics v_new = row_count;
  insert into public.instagram_deletions as d (code, accounts) values (v_code, v_new)
  on conflict (code) do update set accounts = d.accounts + v_new;
  return query select v_code, coalesce(cardinality(v_ids), 0);
end;
$$;

-- The end of a deletion request, after the batches above: all at once, so nothing can be added in between. A chat that
-- the batches passed over goes with the connection, and its notices with it.
create or replace function public.instagram_delete_account(p_org uuid, p_connection uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_live_since timestamptz;
  v_code text;
begin
  select deletion_code into v_code from public.instagram_connections
    where organization_id = p_org and id = p_connection and deletion_code is not null for update;
  if not found then
    return;
  end if;
  delete from public.notifications n
   where n.organization_id = p_org
     and ((n.entity_type = 'instagram_connection' and n.entity_id = p_connection)
       or (n.entity_type = 'instagram_chat' and n.entity_id in (
             select c.id from public.instagram_chats c where c.organization_id = p_org and c.connection_id = p_connection)));

  -- Rules and their sends belong to the workspace. When it has connected another account since, that account keeps its own.
  select created_at into v_live_since from public.instagram_connections
   where organization_id = p_org and id <> p_connection and status in ('CONNECTED', 'RECONNECT_NEEDED');
  delete from public.instagram_rule_sends
   where organization_id = p_org and (v_live_since is null or sent_at < v_live_since);
  if v_live_since is null then
    delete from public.instagram_rules where organization_id = p_org;
  end if;
  delete from public.instagram_connections where organization_id = p_org and id = p_connection;
  update public.instagram_deletions set deleted = deleted + 1 where code = v_code;
end;
$$;

alter table public.instagram_deletions enable row level security;
alter table public.instagram_jobs enable row level security;
revoke all on public.instagram_deletions, public.instagram_jobs from anon, authenticated;
grant all on public.instagram_deletions, public.instagram_jobs to service_role;

revoke all on function public.instagram_claim_job(text, int) from public, anon, authenticated;
revoke all on function public.instagram_waiting_chats(int) from public, anon, authenticated;
revoke all on function public.instagram_stray_credits(int, uuid) from public, anon, authenticated;
revoke all on function public.instagram_delete_old_events(int) from public, anon, authenticated;
revoke all on function public.instagram_delete_chats(int, uuid) from public, anon, authenticated;
revoke all on function public.instagram_start_deletion(text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.instagram_delete_account(uuid, uuid) from public, anon, authenticated;
grant execute on function public.instagram_claim_job(text, int) to service_role;
grant execute on function public.instagram_waiting_chats(int) to service_role;
grant execute on function public.instagram_stray_credits(int, uuid) to service_role;
grant execute on function public.instagram_delete_old_events(int) to service_role;
grant execute on function public.instagram_delete_chats(int, uuid) to service_role;
grant execute on function public.instagram_start_deletion(text, timestamptz, text) to service_role;
grant execute on function public.instagram_delete_account(uuid, uuid) to service_role;
