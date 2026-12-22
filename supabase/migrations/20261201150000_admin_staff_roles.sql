-- Limited admin role for the PostBus Sales & Marketing team.
-- platform_admins stays the Super Admin list (full access). Rows here only unlock
-- Sales & Support, read-only Accounts list and read-only Affiliates (enforced in the API).

create table if not exists public.admin_staff (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  role text not null default 'sales_marketing',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint admin_staff_role_chk check (role in ('sales_marketing'))
);

create unique index if not exists admin_staff_email_uidx on public.admin_staff (lower(email));

alter table public.admin_staff enable row level security;

-- A staff member may read their own row (used by the sign-in redirect). Writes are service-role only.
drop policy if exists admin_staff_read_own on public.admin_staff;
create policy admin_staff_read_own on public.admin_staff
  for select using (user_id = auth.uid());

revoke all on public.admin_staff from anon;
revoke insert, update, delete on public.admin_staff from authenticated;
