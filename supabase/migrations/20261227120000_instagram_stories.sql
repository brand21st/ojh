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
