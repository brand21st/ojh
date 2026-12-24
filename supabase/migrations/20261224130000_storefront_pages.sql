-- Store Builder pages: About, Contact, FAQ and custom pages of a merchant's store.
-- Additive only. A store without rows here is unchanged.

-- Fail fast instead of queueing live traffic behind this if organizations is busy; it is safe to retry.
set local lock_timeout = '3s';

create table if not exists public.storefront_pages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  slug text not null,
  kind text not null,
  draft jsonb,
  published jsonb,
  draft_updated_at timestamptz,
  first_published_at timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint storefront_pages_org_slug_uidx unique (organization_id, slug),
  constraint storefront_pages_kind_chk check (kind in ('about', 'contact', 'faq', 'custom')),
  constraint storefront_pages_slug_chk check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 60),
  constraint storefront_pages_content_chk check (draft is not null or published is not null)
);

comment on column public.storefront_pages.draft is
  'Working copy of the page. Never read by the public store.';
comment on column public.storefront_pages.published is
  'Copy the public store renders. Null = not live.';

create unique index if not exists storefront_pages_org_kind_uidx
  on public.storefront_pages (organization_id, kind)
  where kind <> 'custom';

drop trigger if exists set_storefront_pages_updated_at on public.storefront_pages;
create trigger set_storefront_pages_updated_at
  before update on public.storefront_pages
  for each row execute function public.set_updated_at();

alter table public.storefront_pages enable row level security;

drop policy if exists storefront_pages_select on public.storefront_pages;
create policy storefront_pages_select on public.storefront_pages
  for select to authenticated using (public.is_org_member(organization_id));
drop policy if exists storefront_pages_insert on public.storefront_pages;
create policy storefront_pages_insert on public.storefront_pages
  for insert to authenticated with check (public.inventory_writer(organization_id));
drop policy if exists storefront_pages_update on public.storefront_pages;
create policy storefront_pages_update on public.storefront_pages
  for update to authenticated using (public.inventory_writer(organization_id))
  with check (public.inventory_writer(organization_id));
drop policy if exists storefront_pages_delete on public.storefront_pages;
create policy storefront_pages_delete on public.storefront_pages
  for delete to authenticated using (public.inventory_writer(organization_id));

-- The public store reads the published copy through the server, so anon gets nothing.
revoke all on table public.storefront_pages from public, anon, authenticated;
grant select, insert, update, delete on table public.storefront_pages to authenticated, service_role;
