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
