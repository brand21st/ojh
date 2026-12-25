-- Instagram campaigns: a DM with products for people who comment on chosen posts, and Instagram's numbers for those posts.
-- Needs 20261227090000_instagram_automation.sql and 20261227094000_instagram_sweep.sql. Apply BEFORE deploying the code.
-- Everything here belongs to one Instagram account, because a workspace can change accounts and post ids belong to the
-- account. It goes when the account's connection is deleted. A disconnect keeps the row, and so keeps all of this.
-- Links carry the workspace or account with them, so the database refuses one that crosses over. This needs Postgres 15
-- or newer, for "on delete set null (chat_id)". Running the file twice is safe.

create unique index if not exists instagram_connections_org_id_idx on public.instagram_connections (organization_id, id);
create unique index if not exists instagram_chats_org_id_idx on public.instagram_chats (organization_id, id);
-- The index above does its work.
drop index if exists public.instagram_chats_org_idx;

-- False until the owner allows it at a login. Campaigns work without it; Instagram's numbers are then not shared.
alter table public.instagram_connections add column if not exists insights_allowed boolean not null default false;

-- As send_after and slow_downs, for answers to comments only, so that a busy post does not stop the chats.
alter table public.instagram_connections add column if not exists comments_after timestamptz;
alter table public.instagram_connections add column if not exists comment_slow_downs int not null default 0;

create table if not exists public.instagram_campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null,
  name text not null check (char_length(name) between 1 and 80),
  all_posts boolean not null default false,
  post_ids text[] not null default '{}' check (cardinality(post_ids) <= 50),
  -- Empty means any comment.
  words text[] not null default '{}' check (cardinality(words) <= 20),
  product_mode text not null default 'pick' check (product_mode in ('pick', 'ai')),
  product_ids uuid[] not null default '{}' check (cardinality(product_ids) <= 3),
  message text not null check (char_length(message) between 1 and 300),
  public_replies text[] not null default '{}' check (cardinality(public_replies) <= 5),
  -- The status is worked out from these times. Null launched_at is a draft.
  launched_at timestamptz,
  starts_at timestamptz,
  ends_at timestamptz,
  paused_at timestamptz,
  archived_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, id),
  foreign key (organization_id, connection_id) references public.instagram_connections(organization_id, id) on delete cascade
);
create index if not exists instagram_campaigns_org_idx on public.instagram_campaigns (organization_id, created_at desc);
create index if not exists instagram_campaigns_creator_idx on public.instagram_campaigns (created_by);

-- One row per comment that a campaign took on.
create table if not exists public.instagram_campaign_sends (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null,
  campaign_id uuid not null,
  media_id text not null,
  comment_id text not null,
  -- Taken away after 180 days. The row stays for the numbers.
  person_id text,
  chat_id uuid,
  state text not null default 'sending' check (state in ('sending', 'sent', 'unknown', 'failed', 'no_products')),
  answered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (organization_id, comment_id),
  unique (organization_id, id),
  foreign key (organization_id, connection_id) references public.instagram_connections(organization_id, id) on delete cascade,
  -- By account, or a send of one account would block deleting another. No cascade: a campaign with sends can be
  -- archived but not deleted, so its orders stay counted.
  foreign key (connection_id, campaign_id) references public.instagram_campaigns(connection_id, id),
  foreign key (organization_id, chat_id) references public.instagram_chats(organization_id, id) on delete set null (chat_id)
);
create index if not exists instagram_campaign_sends_campaign_idx on public.instagram_campaign_sends (campaign_id, created_at);
create index if not exists instagram_campaign_sends_chat_idx on public.instagram_campaign_sends (chat_id, created_at desc);
create index if not exists instagram_campaign_sends_connection_idx on public.instagram_campaign_sends (connection_id);
create index if not exists instagram_campaign_sends_open_idx on public.instagram_campaign_sends (connection_id, created_at) where state = 'sending';

-- Keyed by account, not workspace: someone who logs in again while a deletion runs gets a new connection with the
-- same post ids, and the deletion must take only the old rows.
create table if not exists public.instagram_posts (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null,
  media_id text not null,
  permalink text,
  thumbnail_url text,
  -- Null when Instagram does not give it.
  caption text,
  is_reel boolean not null default false,
  posted_at timestamptz,
  -- When Instagram first said that the post does not exist any more.
  missing_at timestamptz,
  -- When its numbers were last asked for.
  checked_at timestamptz,
  primary key (connection_id, media_id),
  foreign key (organization_id, connection_id) references public.instagram_connections(organization_id, id) on delete cascade
);
-- "Let AI choose": the products picked for this post, and when. And when the last question to the AI began that has
-- brought nothing yet: it is running, or it failed.
alter table public.instagram_posts add column if not exists picked_product_ids uuid[];
alter table public.instagram_posts add column if not exists picked_at timestamptz;
alter table public.instagram_posts add column if not exists pick_tried_at timestamptz;
create index if not exists instagram_posts_org_idx on public.instagram_posts (organization_id, media_id);

-- Totals since the post was published, as they stood on that day in India. Null means Instagram did not give the number.
create table if not exists public.instagram_post_numbers (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null,
  media_id text not null,
  day date not null,
  views bigint,
  reach bigint,
  likes bigint,
  comments bigint,
  saves bigint,
  shares bigint,
  primary key (connection_id, media_id, day),
  foreign key (connection_id, media_id) references public.instagram_posts(connection_id, media_id) on delete cascade
);
create index if not exists instagram_post_numbers_org_idx on public.instagram_post_numbers (organization_id, day);

alter table public.instagram_clicks add column if not exists campaign_send_id uuid;
alter table public.instagram_clicks drop constraint if exists instagram_clicks_campaign_send_fkey;
alter table public.instagram_clicks add constraint instagram_clicks_campaign_send_fkey
  foreign key (organization_id, campaign_send_id) references public.instagram_campaign_sends(organization_id, id)
  on delete set null (campaign_send_id);
create index if not exists instagram_clicks_campaign_send_idx on public.instagram_clicks (campaign_send_id);

-- Nothing has written to this table before, so it is empty.
alter table public.instagram_rule_sends add column if not exists connection_id uuid not null;
alter table public.instagram_rule_sends drop constraint if exists instagram_rule_sends_connection_fkey;
alter table public.instagram_rule_sends add constraint instagram_rule_sends_connection_fkey
  foreign key (organization_id, connection_id) references public.instagram_connections(organization_id, id) on delete cascade;
create index if not exists instagram_rule_sends_connection_idx on public.instagram_rule_sends (connection_id);

-- As before, and saves which account sends. The limit still counts per workspace.
drop function if exists public.instagram_claim_rule_send(uuid, text, text, text, int);
create or replace function public.instagram_claim_rule_send(
  p_org uuid, p_connection uuid, p_kind text, p_person text, p_target text, p_hours int
)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  if not exists (select 1 from public.instagram_connections where id = p_connection and organization_id = p_org) then
    raise exception 'instagram_claim_rule_send: connection not found';
  end if;
  insert into public.instagram_rule_sends as s (organization_id, connection_id, kind, person_id, target_id)
  values (p_org, p_connection, p_kind, p_person, p_target)
  on conflict (organization_id, kind, person_id, target_id) do update
     set sent_at = now(), connection_id = excluded.connection_id
   where s.sent_at <= now() - make_interval(hours => p_hours);
  return found;
end;
$$;

-- Takes on a comment: claims the person and post, and saves the send, in one step. So a crash cannot leave a person
-- claimed without a send to show for it. Returns the send's id, or null when this comment has a send already or the
-- person had a DM for this post in the last p_hours. The caller makes the id, to let go of it when the answer is lost.
create or replace function public.instagram_claim_campaign_send(
  p_org uuid, p_connection uuid, p_campaign uuid, p_send uuid, p_media text, p_comment text, p_person text, p_hours int
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into public.instagram_campaign_sends (id, organization_id, connection_id, campaign_id, media_id, comment_id, person_id)
  values (p_send, p_org, p_connection, p_campaign, p_media, p_comment, p_person)
  on conflict (organization_id, comment_id) do nothing;
  if not found then
    return null;
  end if;
  if not public.instagram_claim_rule_send(p_org, p_connection, 'comment', p_person, p_media, p_hours) then
    delete from public.instagram_campaign_sends where id = p_send and organization_id = p_org;
    return null;
  end if;
  return p_send;
end;
$$;

-- For a DM that surely did not go out: the person can be answered again. The send goes too, with its links, or stays as
-- 'failed' with p_failed. Does nothing once the send has another result.
create or replace function public.instagram_release_campaign_send(p_org uuid, p_send uuid, p_failed boolean default false)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_send public.instagram_campaign_sends;
begin
  select * into v_send from public.instagram_campaign_sends
   where id = p_send and organization_id = p_org and state = 'sending' for update;
  if not found then
    return false;
  end if;
  -- Both were written in one transaction, so the time tells this claim from a newer one.
  delete from public.instagram_rule_sends
   where organization_id = p_org and kind = 'comment' and person_id = v_send.person_id and target_id = v_send.media_id
     and sent_at = v_send.created_at;
  if p_failed then
    update public.instagram_campaign_sends set state = 'failed' where id = p_send and organization_id = p_org;
  else
    delete from public.instagram_clicks where organization_id = p_org and campaign_send_id = p_send;
    delete from public.instagram_campaign_sends where id = p_send and organization_id = p_org;
  end if;
  return true;
end;
$$;

-- Saves a DM that went out ('sent') or may have ('unknown') in the person's chat, together with the result of its send.
-- Makes the chat when there is none: without a 24-hour window, and with no reply due. The echo of the DM and the worker
-- that sent it both call this, in any order. Returns the chat.
create or replace function public.instagram_finish_campaign_send(
  p_org uuid, p_send uuid, p_status text, p_person text, p_text text, p_at timestamptz,
  p_mid text default null, p_username text default null
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_key text := 'campaign:' || p_send::text;
  v_send public.instagram_campaign_sends;
  v_chat uuid;
  v_before uuid;
begin
  if p_status not in ('sent', 'unknown') then
    raise exception 'instagram_finish_campaign_send: wrong status';
  end if;
  select * into v_send from public.instagram_campaign_sends
   where id = p_send and organization_id = p_org and state in ('sending', 'unknown', 'sent') for update;
  if not found then
    return null;
  end if;
  if v_send.state = 'sent' then
    -- The echo was first, and it does not carry the name.
    update public.instagram_chats set username = coalesce(username, p_username) where id = v_send.chat_id and organization_id = p_org;
    return v_send.chat_id;
  end if;

  insert into public.instagram_chats (organization_id, connection_id, customer_igsid)
  values (p_org, v_send.connection_id, p_person)
  on conflict (connection_id, customer_igsid) do nothing;
  update public.instagram_chats set username = coalesce(username, p_username)
   where organization_id = p_org and connection_id = v_send.connection_id and customer_igsid = p_person
  returning id into v_chat;

  select chat_id into v_before from public.instagram_messages where organization_id = p_org and send_key = v_key and send_status = 'unknown';
  if v_before is null then
    perform public.instagram_save_message(
      p_org => p_org, p_chat => v_chat, p_sender => 'rule', p_status => p_status, p_at => p_at, p_text => p_text,
      p_mid => p_mid, p_send_key => v_key);
  elsif p_status = 'sent' then
    update public.instagram_messages set send_status = 'sent', ig_message_id = p_mid, chat_id = v_chat
     where organization_id = p_org and send_key = v_key;
    if v_before <> v_chat then
      -- The comment named the person by another id than the DM.
      update public.instagram_chats set last_message_at = greatest(last_message_at, p_at) where id = v_chat and organization_id = p_org;
      delete from public.instagram_chats c
       where c.id = v_before and c.organization_id = p_org
         and not exists (select 1 from public.instagram_messages m where m.chat_id = c.id);
    end if;
  end if;
  update public.instagram_campaign_sends set state = p_status, chat_id = v_chat where id = p_send and organization_id = p_org;
  return v_chat;
end;
$$;

-- When each person in this chat first wrote back after a campaign's DM, within 7 days, in the message's own time. A message
-- answers only the newest DM before it. Worked out from what is saved, so the order of events and repeats do not matter,
-- and what one call missed the next one finds.
create or replace function public.instagram_mark_answers(p_org uuid, p_chat uuid)
returns void
language sql
security invoker
set search_path = public
as $$
  with dms as (
    select id, created_at, lead(created_at) over (order by created_at, id) as next_at
      from public.instagram_campaign_sends
     where organization_id = p_org and chat_id = p_chat and state in ('sent', 'unknown')
  ), answers as (
    select dms.id,
           (select min(m.created_at) from public.instagram_messages m
             where m.organization_id = p_org and m.chat_id = p_chat and m.direction = 'inbound'
               and m.created_at > dms.created_at and m.created_at < dms.created_at + interval '7 days'
               and (dms.next_at is null or m.created_at <= dms.next_at)) as answered_at
      from dms
  )
  update public.instagram_campaign_sends s set answered_at = a.answered_at
    from answers a
   where s.id = a.id and s.organization_id = p_org and s.answered_at is distinct from a.answered_at;
$$;

-- The person can answer before the DM's result is saved, whoever saves it.
create or replace function public.instagram_mark_answers_of_send()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  perform public.instagram_mark_answers(new.organization_id, new.chat_id);
  return null;
end;
$$;
drop trigger if exists instagram_campaign_sends_answers on public.instagram_campaign_sends;
create trigger instagram_campaign_sends_answers after update of state, chat_id on public.instagram_campaign_sends
  for each row when (new.chat_id is not null and (new.state, new.chat_id) is distinct from (old.state, old.chat_id))
  execute function public.instagram_mark_answers_of_send();

-- As before, but a comment that still waits is kept a day longer. It can come in up to 7 days after it was written and
-- must not go before it is handled, which saves how it ended.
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
        and not (kind = 'comment' and status in ('new', 'working') and created_at >= now() - interval '8 days')
      order by created_at limit p_limit for update skip locked
   );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- As before, but rule sends now go with their connection, like campaigns, their sends, posts and post numbers.
create or replace function public.instagram_delete_account(p_org uuid, p_connection uuid)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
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

  -- Rules belong to the workspace. When it has connected another account since, that account keeps them.
  if not exists (
    select 1 from public.instagram_connections
     where organization_id = p_org and id <> p_connection and status in ('CONNECTED', 'RECONNECT_NEEDED')
  ) then
    delete from public.instagram_rules where organization_id = p_org;
  end if;
  delete from public.instagram_connections where organization_id = p_org and id = p_connection;
  update public.instagram_deletions set deleted = deleted + 1 where code = v_code;
end;
$$;

alter table public.instagram_campaigns enable row level security;
alter table public.instagram_campaign_sends enable row level security;
alter table public.instagram_posts enable row level security;
alter table public.instagram_post_numbers enable row level security;
-- Service role only: the server checks the team member's permission on every request.
revoke all on public.instagram_campaigns, public.instagram_campaign_sends, public.instagram_posts,
  public.instagram_post_numbers from anon, authenticated;
grant all on public.instagram_campaigns, public.instagram_campaign_sends, public.instagram_posts,
  public.instagram_post_numbers to service_role;

revoke all on function public.instagram_claim_rule_send(uuid, uuid, text, text, text, int) from public, anon, authenticated;
revoke all on function public.instagram_delete_account(uuid, uuid) from public, anon, authenticated;
revoke all on function public.instagram_delete_old_events(int) from public, anon, authenticated;
grant execute on function public.instagram_delete_old_events(int) to service_role;
grant execute on function public.instagram_claim_rule_send(uuid, uuid, text, text, text, int) to service_role;
grant execute on function public.instagram_delete_account(uuid, uuid) to service_role;
revoke all on function public.instagram_claim_campaign_send(uuid, uuid, uuid, uuid, text, text, text, int) from public, anon, authenticated;
grant execute on function public.instagram_claim_campaign_send(uuid, uuid, uuid, uuid, text, text, text, int) to service_role;
revoke all on function public.instagram_release_campaign_send(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.instagram_release_campaign_send(uuid, uuid, boolean) to service_role;
revoke all on function public.instagram_finish_campaign_send(uuid, uuid, text, text, text, timestamptz, text, text) from public, anon, authenticated;
grant execute on function public.instagram_finish_campaign_send(uuid, uuid, text, text, text, timestamptz, text, text) to service_role;
revoke all on function public.instagram_mark_answers(uuid, uuid) from public, anon, authenticated;
grant execute on function public.instagram_mark_answers(uuid, uuid) to service_role;
revoke all on function public.instagram_mark_answers_of_send() from public, anon, authenticated;
