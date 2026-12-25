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
  -- Both name the person: the comment shows who wrote it. After 180 days comment_id becomes 'gone:' + id and person_id
  -- null. The row stays for the numbers.
  comment_id text not null,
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
-- The same for all DMs of one person from this account, so that people can be counted after person_id is gone. Random, so it
-- leads back to nobody. Never log or show it. Two DMs claimed at the same moment can get two keys.
alter table public.instagram_campaign_sends add column if not exists person_key uuid not null default gen_random_uuid();
create index if not exists instagram_campaign_sends_person_key_idx on public.instagram_campaign_sends (connection_id, person_id, created_at)
  where person_id is not null;
create index if not exists instagram_campaign_sends_campaign_idx on public.instagram_campaign_sends (campaign_id, created_at);
create index if not exists instagram_campaign_sends_chat_idx on public.instagram_campaign_sends (chat_id, created_at desc);
-- Also finds an account's posts with sends, without reading every send.
create index if not exists instagram_campaign_sends_post_idx on public.instagram_campaign_sends (connection_id, media_id, created_at);
-- For instagram_mark_answers. Nearly empty: a send gets its chat together with its result, except after a crash.
create index if not exists instagram_campaign_sends_no_chat_idx on public.instagram_campaign_sends (connection_id, person_id, created_at)
  where chat_id is null and person_id is not null and state in ('sent', 'unknown');
-- For taking away the person after 180 days.
create index if not exists instagram_campaign_sends_person_idx on public.instagram_campaign_sends (created_at) where person_id is not null;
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
  -- When the minute job last asked Instagram about it. A new row starts with this, before its details are known.
  checked_at timestamptz,
  primary key (connection_id, media_id),
  foreign key (organization_id, connection_id) references public.instagram_connections(organization_id, id) on delete cascade
);
-- "Let AI choose": the products picked for this post, and when. And when the last question to the AI began that has
-- brought nothing yet: it is running, or it failed. Both can hold a shifted time, up to a day earlier or 2 hours later than
-- it happened, to look again sooner or later (see post-products.ts), so never show them as the time of something.
alter table public.instagram_posts add column if not exists picked_product_ids uuid[];
alter table public.instagram_posts add column if not exists picked_at timestamptz;
alter table public.instagram_posts add column if not exists pick_tried_at timestamptz;
-- When Instagram last gave the details. Null: only the id is known, or that the post is gone.
alter table public.instagram_posts add column if not exists details_at timestamptz;
-- The day in India on which Instagram last gave none of its numbers, so that this is logged once a day.
alter table public.instagram_posts add column if not exists numbers_empty_on date;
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
-- Its index is instagram_clicks_org_send_idx in 20261227110000. Without it, deleting a send scans every link.

-- Nothing has written to this table before, so it is empty.
alter table public.instagram_rule_sends add column if not exists connection_id uuid not null;
alter table public.instagram_rule_sends drop constraint if exists instagram_rule_sends_connection_fkey;
alter table public.instagram_rule_sends add constraint instagram_rule_sends_connection_fkey
  foreign key (organization_id, connection_id) references public.instagram_connections(organization_id, id) on delete cascade;
create index if not exists instagram_rule_sends_connection_idx on public.instagram_rule_sends (connection_id);
create index if not exists instagram_rule_sends_sent_idx on public.instagram_rule_sends (sent_at);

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
  insert into public.instagram_campaign_sends (id, organization_id, connection_id, campaign_id, media_id, comment_id, person_id, person_key)
  values (p_send, p_org, p_connection, p_campaign, p_media, p_comment, p_person, coalesce(
    -- Only rows with a DM: the others have a key of their own.
    (select s.person_key from public.instagram_campaign_sends s
      where s.organization_id = p_org and s.connection_id = p_connection and s.person_id = p_person
        and s.state in ('sending', 'sent', 'unknown')
      order by s.created_at desc limit 1),
    gen_random_uuid()))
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
-- and what one call missed the next one finds. First it links DMs of the last 7 days whose worker died before this person had
-- a chat. One still 'sending' gets its chat when it is closed.
-- Known limit: when a message and the result of a second DM are saved at the same moment, two calls that do not see each
-- other can count one answer for both DMs, until the person's next message. No lock on the chat: with an echo it can deadlock.
create or replace function public.instagram_mark_answers(p_org uuid, p_chat uuid)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.instagram_campaign_sends s set chat_id = c.id
    from public.instagram_chats c
   where c.id = p_chat and c.organization_id = p_org
     and s.organization_id = c.organization_id and s.connection_id = c.connection_id and s.person_id = c.customer_igsid
     and s.chat_id is null and s.person_id is not null and s.state in ('sent', 'unknown')
     and s.created_at > now() - interval '7 days';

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

-- The person can answer before the DM's result is saved, whoever saves it. An error here must not undo that result: the DM
-- went out, and the person's next message repairs the mark.
create or replace function public.instagram_mark_answers_of_send()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  perform public.instagram_mark_answers(new.organization_id, new.chat_id);
  return null;
exception when others then
  -- The code only: the error's own words can repeat private data.
  raise warning 'instagram: the answers of send % were not marked (%)', new.id, sqlstate;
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

-- For instagram_claim_events_by_kind. Very many comments can wait, and neither the shops nor the chats may wait for them.
create index if not exists instagram_events_comments_idx on public.instagram_events (connection_id, run_after, created_at)
  where kind = 'comment' and status in ('new', 'working');
create index if not exists instagram_events_rest_idx on public.instagram_events (run_after)
  where kind <> 'comment' and status in ('new', 'working');

-- As instagram_claim_events, but only comments or only the rest: answering comments is slow, and chats must not wait for it.
-- Comments: one of each account first, then a second of each, so a busy account does not hold back the others. When there
-- are more accounts than places, chance decides, so each has its turn. An account that Instagram slowed down is left out,
-- except for its comments of more than 7 days ago: they only end. A comment that was tried 5 times comes back 5 times more
-- with 6 or more attempts: not to be answered, only to save how it ended.
create or replace function public.instagram_claim_events_by_kind(p_limit int, p_comments boolean)
returns setof public.instagram_events
language plpgsql
security invoker
set search_path = public
as $$
begin
  if not p_comments then
    return query
      with due as (
        select id
          from public.instagram_events
         where kind <> 'comment' and status in ('new', 'working') and run_after <= now()
         order by run_after
         limit p_limit
         for update skip locked
      )
      select e.* from due cross join lateral public.instagram_claim_events(1, due.id) e order by e.created_at;
    return;
  end if;

  return query
    with turns as (
      select w.id, row_number() over (partition by n.id order by w.run_after, w.id) as place
        from public.instagram_connections n
       cross join lateral (
         select e.id, e.run_after
           from public.instagram_events e
          where e.connection_id = n.id and e.kind = 'comment' and e.status in ('new', 'working') and e.run_after <= now()
            and e.created_at < case when greatest(n.comments_after, n.send_after) > now() then now() - interval '7 days' else 'infinity' end
          order by e.run_after
          limit p_limit
          for update skip locked
       ) w
    ), due as (
      select id from turns order by place, random() limit p_limit
    ), taken as (
      update public.instagram_events e
         set status = case when e.attempts >= 10 then 'failed' else 'working' end,
             attempts = least(e.attempts + 1, 10),
             run_after = now() + interval '2 minutes'
        from due
       where e.id = due.id
      returning e.*
    )
    select * from taken where status = 'working' order by created_at;
end;
$$;

-- Posts to ask Instagram about: those of campaigns that run or ended in the last 7 days, and those with a send in the last
-- 30 days. Each once in 6 hours, a missing one once a day. Only accounts that are connected now. One post of each account
-- first, then a second of each, so a large account does not hold back the others. The longest unasked come first.
create or replace function public.instagram_due_posts(p_limit int, p_now timestamptz)
returns table (organization_id uuid, connection_id uuid, media_id text, empty_today boolean)
language sql
stable
security invoker
set search_path = public
as $$
  with recursive accounts as (
    select n.id, n.organization_id from public.instagram_connections n where n.status = 'CONNECTED' and n.deletion_code is null
  ), answered as (
    -- Jumps from post to post in the index. An account can have very many sends for one post.
    select a.id, (select min(s.media_id) from public.instagram_campaign_sends s where s.connection_id = a.id) as media_id
      from accounts a
    union all
    select b.id, (select min(s.media_id) from public.instagram_campaign_sends s where s.connection_id = b.id and s.media_id > b.media_id)
      from answered b
     where b.media_id is not null
  ), wanted as (
    select b.id, b.media_id
      from answered b
     where exists (
       select 1 from public.instagram_campaign_sends s
        where s.connection_id = b.id and s.media_id = b.media_id and s.created_at > p_now - interval '30 days')
    union
    select a.id, unnest(c.post_ids)
      from accounts a
      join public.instagram_campaigns c on c.connection_id = a.id
     where c.launched_at is not null and c.archived_at is null
       and case when c.ends_at <= p_now then c.ends_at > p_now - interval '7 days'
                else c.paused_at is null and coalesce(c.starts_at, p_now) <= p_now end
  ), known as (
    select a.organization_id, w.id, w.media_id, p.checked_at, p.missing_at,
           coalesce(p.numbers_empty_on = (p_now at time zone 'Asia/Kolkata')::date, false) as empty_today,
           max(p.checked_at) over (partition by w.id) as last_asked
      from wanted w
      join accounts a on a.id = w.id
      left join public.instagram_posts p on p.connection_id = w.id and p.media_id = w.media_id
  ), due as (
    select k.*, row_number() over (partition by k.id order by k.checked_at nulls first, k.media_id) as place
      from known k
     where (k.checked_at is null or k.checked_at <= p_now - interval '6 hours')
       and (k.missing_at is null or coalesce(k.checked_at, k.missing_at) <= p_now - interval '1 day')
  )
  select d.organization_id, d.id, d.media_id, d.empty_today
    from due d
   order by d.place, d.last_asked nulls first, d.id
   limit p_limit;
$$;

-- True for one caller: the others see that the post was just asked about.
create or replace function public.instagram_claim_post(p_org uuid, p_connection uuid, p_media text, p_now timestamptz)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into public.instagram_posts as p (organization_id, connection_id, media_id, checked_at)
  values (p_org, p_connection, p_media, p_now)
  on conflict (connection_id, media_id) do update set checked_at = excluded.checked_at
   where p.organization_id = p_org and (p.checked_at is null or p.checked_at <= p_now - interval '6 hours');
  return found;
end;
$$;

-- Closes sends whose worker died, perhaps after the DM went out. No worker lives for 10 minutes. With the chat, so that
-- answers are still traced.
create or replace function public.instagram_close_campaign_sends(p_limit int)
returns int
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count int;
begin
  update public.instagram_campaign_sends s
     set state = 'unknown',
         chat_id = (select c.id from public.instagram_chats c
                     where c.organization_id = s.organization_id and c.connection_id = s.connection_id and c.customer_igsid = s.person_id)
   where s.id in (
     select id from public.instagram_campaign_sends
      where state = 'sending' and created_at < now() - interval '10 minutes'
      order by created_at limit p_limit for update skip locked
   );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Who got a campaign's DM, and for which comment, after 180 days. The send stays for the numbers. No event can bring the
-- comment back by then: events are deleted after 8 days.
create or replace function public.instagram_forget_people(p_limit int)
returns int
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count int;
begin
  update public.instagram_campaign_sends set person_id = null, comment_id = 'gone:' || id
   where id in (
     select id from public.instagram_campaign_sends
      where person_id is not null and created_at < now() - interval '180 days'
      order by created_at limit p_limit for update skip locked
   );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- They guard 24 hours and name a person.
create or replace function public.instagram_delete_old_rule_sends(p_limit int)
returns int
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count int;
begin
  delete from public.instagram_rule_sends
   where (organization_id, kind, person_id, target_id) in (
     select organization_id, kind, person_id, target_id from public.instagram_rule_sends
      where sent_at < now() - interval '2 days'
      order by sent_at limit p_limit for update skip locked
   );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Before instagram_delete_account: an account can have too many of these for one statement. Returns how many went. Posts
-- and their numbers are few enough: 365,000 numbers go in a quarter of a second.
create or replace function public.instagram_delete_account_batch(p_org uuid, p_connection uuid, p_limit int)
returns int
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_sends int;
  v_claims int;
  v_events int;
begin
  delete from public.instagram_campaign_sends
   where id in (
     select id from public.instagram_campaign_sends
      where organization_id = p_org and connection_id = p_connection limit p_limit for update skip locked
   );
  get diagnostics v_sends = row_count;
  delete from public.instagram_rule_sends
   where (organization_id, kind, person_id, target_id) in (
     select organization_id, kind, person_id, target_id from public.instagram_rule_sends
      where organization_id = p_org and connection_id = p_connection limit p_limit for update skip locked
   );
  get diagnostics v_claims = row_count;
  delete from public.instagram_events
   where id in (
     select id from public.instagram_events
      where organization_id = p_org and connection_id = p_connection limit p_limit for update skip locked
   );
  get diagnostics v_events = row_count;
  return v_sends + v_claims + v_events;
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
revoke all on function public.instagram_claim_events_by_kind(int, boolean) from public, anon, authenticated;
grant execute on function public.instagram_claim_events_by_kind(int, boolean) to service_role;
revoke all on function public.instagram_due_posts(int, timestamptz) from public, anon, authenticated;
grant execute on function public.instagram_due_posts(int, timestamptz) to service_role;
revoke all on function public.instagram_claim_post(uuid, uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.instagram_claim_post(uuid, uuid, text, timestamptz) to service_role;
revoke all on function public.instagram_close_campaign_sends(int) from public, anon, authenticated;
grant execute on function public.instagram_close_campaign_sends(int) to service_role;
revoke all on function public.instagram_forget_people(int) from public, anon, authenticated;
grant execute on function public.instagram_forget_people(int) to service_role;
revoke all on function public.instagram_delete_old_rule_sends(int) from public, anon, authenticated;
grant execute on function public.instagram_delete_old_rule_sends(int) to service_role;
revoke all on function public.instagram_delete_account_batch(uuid, uuid, int) from public, anon, authenticated;
grant execute on function public.instagram_delete_account_batch(uuid, uuid, int) to service_role;
