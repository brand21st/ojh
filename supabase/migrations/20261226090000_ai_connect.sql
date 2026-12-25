-- AI connector: seller connections to ChatGPT and Claude. Additive. Apply BEFORE deploying the code.
create table if not exists public.ai_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  client_key text not null check (client_key in ('chatgpt', 'claude')),
  created_at timestamptz not null default now(),
  activated_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid
);
create index if not exists ai_connections_org_idx on public.ai_connections (organization_id, created_at desc);
create index if not exists ai_connections_user_idx on public.ai_connections (user_id);

-- One row per sign-in code, access key or refresh key. Only the keyed hash is stored.
create table if not exists public.ai_connection_secrets (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references public.ai_connections(id) on delete cascade,
  kind text not null check (kind in ('code', 'access', 'refresh')),
  secret_hash text not null unique,
  redirect_uri text,
  code_challenge text,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  constraint ai_connection_secrets_code_check
    check (kind <> 'code' or (redirect_uri is not null and code_challenge is not null))
);
create index if not exists ai_connection_secrets_connection_idx on public.ai_connection_secrets (connection_id);

alter table public.ai_connections enable row level security;
alter table public.ai_connection_secrets enable row level security;
-- Service role only: the connector and the dashboard route check membership themselves.
revoke all on public.ai_connections, public.ai_connection_secrets from anon, authenticated;
grant all on public.ai_connections, public.ai_connection_secrets to service_role;
