-- The chat list on the Instagram page. Additive. Needs 20261227090000_instagram_automation.sql. Apply BEFORE deploying the code.

-- Newest first, with the last message that reached someone. A message Instagram refused, or one the customer
-- took back, is passed over. "Waiting" means that message is the customer's.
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
         m.sender, left(m.text, 160), m.media, coalesce(m.direction = 'inbound', false)
    from public.instagram_chats c
    left join lateral (
      select x.sender, x.text, x.media, x.direction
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
