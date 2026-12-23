-- Tenant policies called is_org_member(organization_id) for every row, so counting 10,000 orders ran
-- 10,000 membership lookups. These policies now look up the caller's workspaces once per query and
-- compare each row with that list, which also lets the organization_id indexes be used.
--
-- Access is unchanged: the same ACTIVE membership of auth.uid() decides what is visible.
-- WITH CHECK keeps is_org_member: writes touch few rows, and the rule for them stays as it was.
--
-- Rollback, per table:
--   alter policy orders_tenant_all on public.orders using (public.is_org_member(organization_id));

-- Fail fast instead of queueing live traffic behind this if a table is busy; it is safe to retry.
set local lock_timeout = '3s';

create or replace function public.current_member_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select m.organization_id
  from public.organization_members m
  where m.user_id = auth.uid()
    and m.status = 'ACTIVE';
$$;

comment on function public.current_member_org_ids() is
  'Workspaces the signed-in user is an active member of. For policies: organization_id = any (array(select public.current_member_org_ids())).';

-- Policies run as the caller, so every role that is_org_member allows must be able to call this too.
grant execute on function public.current_member_org_ids() to anon, authenticated, service_role;

alter policy orders_tenant_all on public.orders
  using (organization_id = any (array(select public.current_member_org_ids())));
alter policy shipments_tenant_all on public.shipments
  using (organization_id = any (array(select public.current_member_org_ids())));
alter policy order_line_items_tenant_all on public.order_line_items
  using (organization_id = any (array(select public.current_member_org_ids())));
alter policy background_jobs_tenant_all on public.background_jobs
  using (organization_id = any (array(select public.current_member_org_ids())));
alter policy labels_tenant_all on public.labels
  using (organization_id = any (array(select public.current_member_org_ids())));
alter policy customers_tenant_all on public.customers
  using (organization_id = any (array(select public.current_member_org_ids())));
alter policy addresses_tenant_all on public.addresses
  using (organization_id = any (array(select public.current_member_org_ids())));
