-- Instagram story replies and mentions. Additive. Needs 20261227090000_instagram_automation.sql. Apply BEFORE deploying
-- the code. Running the file twice is safe.

-- Where Instagram shows the story that mentions the shop. Only the link: PostBus never opens it and keeps no copy.
alter table public.instagram_messages add column if not exists mention_url text;

-- A customer's message gets one automatic answer. A story rule and the AI can both begin one at the same moment, so the
-- second is not saved, and then it is not sent. instagram_save_message holds the chat's row, so the two come here one
-- after the other. It then returns null, as for a send key that was used before.
create or replace function public.instagram_skip_second_answer()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if exists (
    select 1 from public.instagram_messages
     where organization_id = new.organization_id and chat_id = new.chat_id and send_status <> 'failed' and answers && new.answers
  ) then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function public.instagram_skip_second_answer() from public, anon, authenticated;
grant execute on function public.instagram_skip_second_answer() to service_role;
drop trigger if exists instagram_messages_one_answer on public.instagram_messages;
create trigger instagram_messages_one_answer before insert on public.instagram_messages
  for each row when (new.answers is not null) execute function public.instagram_skip_second_answer();

-- Has the reply run answer what a customer wrote since p_since: at p_at, or sooner when a newer message has a reply due.
-- In one step, because a message or a story's answer can change the same times in between, and a question would be lost.
-- With p_lock: for the run that holds the chat, which lets go of it. Without: for a message that no run holds. A run that
-- answers it, or something older, asks again itself when it must.
create or replace function public.instagram_ask_reply(
  p_org uuid, p_chat uuid, p_since timestamptz, p_at timestamptz, p_lock timestamptz default null, p_discards int default null
)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.instagram_chats
     set reply_since = case when reply_due_at is null then p_since else least(reply_since, p_since) end,
         reply_due_at = coalesce(reply_due_at, p_at),
         reply_discards = coalesce(p_discards, reply_discards),
         reply_lock_until = case when p_lock is null then reply_lock_until end
   where id = p_chat and organization_id = p_org
     and case when p_lock is null then reply_lock_until is null or reply_since > p_since else reply_lock_until = p_lock end;
$$;
revoke all on function public.instagram_ask_reply(uuid, uuid, timestamptz, timestamptz, timestamptz, int) from public, anon, authenticated;
grant execute on function public.instagram_ask_reply(uuid, uuid, timestamptz, timestamptz, timestamptz, int) to service_role;

-- One rule for each story, and one for mentions. Of doubled rules the newest stays, because that one was used.
delete from public.instagram_rules old using public.instagram_rules new
 where old.kind in ('story_reply', 'story_mention') and new.kind = old.kind and new.organization_id = old.organization_id
   and (old.kind = 'story_mention' or new.config->>'storyId' = old.config->>'storyId')
   and (new.created_at, new.id) > (old.created_at, old.id);
create unique index if not exists instagram_rules_story_idx on public.instagram_rules (organization_id, (config->>'storyId')) where kind = 'story_reply';
create unique index if not exists instagram_rules_mention_idx on public.instagram_rules (organization_id) where kind = 'story_mention';

-- Saves a story's products (none removes them) or the mention message. created_at stays, so that other products do not make
-- a link last longer: links of more than 48 hours are not used any more, and are cleared here. False when the account was
-- disconnected or its data is being deleted. The lock makes a deletion wait, so it takes this rule with it.
create or replace function public.instagram_save_story_rule(p_org uuid, p_connection uuid, p_kind text, p_config jsonb, p_enabled boolean default true)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
begin
  perform 1 from public.instagram_connections
    where organization_id = p_org and id = p_connection and status <> 'DISCONNECTED' and deletion_code is null for share;
  if not found then
    return false;
  end if;
  if p_kind = 'story_reply' then
    delete from public.instagram_rules
     where organization_id = p_org and kind = 'story_reply'
       and (created_at < now() - interval '48 hours'
            or (config->>'storyId' = p_config->>'storyId' and jsonb_array_length(p_config->'productIds') = 0));
    if jsonb_array_length(p_config->'productIds') > 0 then
      insert into public.instagram_rules (organization_id, kind, config, enabled) values (p_org, p_kind, p_config, p_enabled)
      on conflict (organization_id, (config->>'storyId')) where kind = 'story_reply'
      do update set config = excluded.config, enabled = excluded.enabled;
    end if;
  elsif p_kind = 'story_mention' then
    insert into public.instagram_rules (organization_id, kind, config, enabled) values (p_org, p_kind, p_config, p_enabled)
    on conflict (organization_id) where kind = 'story_mention'
    do update set config = excluded.config, enabled = excluded.enabled;
  else
    raise exception 'instagram_save_story_rule: not a story rule';
  end if;
  return true;
end;
$$;
revoke all on function public.instagram_save_story_rule(uuid, uuid, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.instagram_save_story_rule(uuid, uuid, text, jsonb, boolean) to service_role;

-- The chat list of 20261227095000, which now says "story" for a message that a story rule sent. "rule" stays for campaigns.
-- After running that file again, run this one again too.
create or replace function public.instagram_list_chats(
  p_org uuid, p_connection uuid, p_filter text, p_before timestamptz, p_before_id uuid, p_limit int
)
returns table (
  id uuid, username text, name text, ai_state text, ai_state_at timestamptz, last_seller_at timestamptz,
  last_message_at timestamptz, window_ends_at timestamptz,
  preview_sender text, preview_text text, preview_media text, waiting boolean
)
language sql
stable
security invoker
set search_path = public
as $$
  select c.id, c.username, c.name, c.ai_state, c.ai_state_at, c.last_seller_at, c.last_message_at, c.window_ends_at,
         case when m.sender = 'rule' and (m.send_key like 'story:%' or m.send_key like 'mention:%') then 'story' else m.sender end,
         left(m.text, 160), m.media, coalesce(m.direction = 'inbound', false)
    from public.instagram_chats c
    left join lateral (
      select x.sender, x.send_key, x.text, x.media, x.direction
        from public.instagram_messages x
       where x.chat_id = c.id and x.organization_id = p_org and x.send_status <> 'failed'
         and (x.text is not null or x.media is not null or x.cards is not null)
       order by x.created_at desc
       limit 1
    ) m on true
   where c.organization_id = p_org
     and c.connection_id = p_connection
     and c.last_message_at is not null
     and (p_before is null or (c.last_message_at, c.id) < (p_before, p_before_id))
     and (p_filter = 'all'
          or (p_filter = 'needs_you' and c.ai_state = 'needs_you')
          or (p_filter = 'waiting' and m.direction = 'inbound'))
   order by c.last_message_at desc, c.id desc
   limit p_limit;
$$;
revoke all on function public.instagram_list_chats(uuid, uuid, text, timestamptz, uuid, int) from public, anon, authenticated;
grant execute on function public.instagram_list_chats(uuid, uuid, text, timestamptz, uuid, int) to service_role;
