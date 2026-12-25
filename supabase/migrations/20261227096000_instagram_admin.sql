-- Changing the free AI replies a month from the admin settings. Additive: one new function.
-- The change and its audit entry are saved together or not at all.

-- p_org null means the amount for everyone. p_replies null takes a workspace's own amount away, so the
-- amount for everyone applies again. Returns false when there is no such workspace.
create or replace function public.instagram_set_free_replies(p_org uuid, p_replies int, p_actor uuid, p_ip text)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_old int;
begin
  if p_replies not between 0 and 10000 or (p_org is null and p_replies is null) then
    raise exception 'free replies must be 0 to 10000' using errcode = '22023';
  end if;
  if p_org is not null and not exists (select 1 from public.organizations where id = p_org) then
    return false;
  end if;

  -- One change at a time, so the old value in the log is right.
  perform pg_advisory_xact_lock(hashtext('instagram_free_replies'));
  select monthly_replies into v_old
    from public.instagram_free_replies where organization_id is not distinct from p_org;
  if v_old is not distinct from p_replies then
    return true;
  end if;

  delete from public.instagram_free_replies where organization_id is not distinct from p_org;
  if p_replies is not null then
    insert into public.instagram_free_replies (organization_id, monthly_replies) values (p_org, p_replies);
  end if;

  insert into public.billing_audit_logs (actor_id, actor_type, action, target_type, target_id, organization_id, ip, metadata)
  values (p_actor, 'SUPER_ADMIN', 'instagram.free_replies_updated', 'instagram_free_replies', p_org::text, p_org, p_ip,
          jsonb_build_object('old', v_old, 'new', p_replies));
  return true;
end;
$$;

revoke all on function public.instagram_set_free_replies(uuid, int, uuid, text) from public, anon, authenticated;
grant execute on function public.instagram_set_free_replies(uuid, int, uuid, text) to service_role;
