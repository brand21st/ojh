-- What the post office directory said about each PIN code, so each one is looked up once.
-- The orders page uses it to warn about a PIN that looks wrong. It never blocks a booking.
-- It holds PIN codes and state names only: no order, customer or workspace data.
-- Only the server reads and writes it.
--
-- Rollback: drop table public.pincode_directory;

create table if not exists public.pincode_directory (
  pincode text primary key check (pincode ~ '^[1-9][0-9]{5}$'),
  -- False when the directory answered that it has no post office for this PIN.
  found boolean not null,
  -- State names as the directory writes them. A few PINs cross a state border.
  states text[] not null default '{}',
  checked_at timestamptz not null default now()
);

alter table public.pincode_directory enable row level security;

revoke all on table public.pincode_directory from public, anon, authenticated;
grant select, insert, update, delete on table public.pincode_directory to service_role;
