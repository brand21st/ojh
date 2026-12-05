-- Smart Customer Onboarding & Activation.
-- Staging-first. Do not apply to production until the user approves.
-- Step completion is computed from existing tables at read time; these tables hold only
-- welcome answers, manual overrides (skipped / needs_assistance), idempotent events and
-- WhatsApp follow-up delivery records. Members read their own org; all writes use the
-- service role through /api/v1/onboarding and /api/admin/onboarding.

create table if not exists public.organization_onboarding (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  welcome_answers jsonb,
  welcome_completed_at timestamptz,
  welcome_dismissed_at timestamptz,
  preferred_language text not null default 'en',
  demo_mode boolean not null default false,
  whatsapp_opt_out_at timestamptz,
  followups_paused_at timestamptz,
  activated_at timestamptz,
  last_step_change_at timestamptz,
  blocked_since timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint organization_onboarding_language_chk check (preferred_language in ('en', 'ml', 'hi', 'ta'))
);

create table if not exists public.organization_onboarding_steps (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  step_key text not null,
  status text not null,
  source text not null default 'user',
  note text,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, step_key),
  constraint organization_onboarding_steps_key_chk check (step_key in (
    'business_profile', 'india_post_credentials', 'contract_ids', 'awb_series', 'sender_address',
    'shopify', 'first_booking', 'first_label', 'team_invite'
  )),
  -- Only manual states are stored. Completed / blocked / in progress come from real data.
  constraint organization_onboarding_steps_status_chk check (status in ('skipped', 'needs_assistance')),
  constraint organization_onboarding_steps_source_chk check (source in ('user', 'admin')),
  constraint organization_onboarding_steps_note_chk check (note is null or char_length(note) <= 500)
);

create table if not exists public.onboarding_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  event text not null,
  dedupe_key text not null unique,
  properties jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists onboarding_events_org_idx
  on public.onboarding_events (organization_id, created_at desc);
create index if not exists onboarding_events_event_idx
  on public.onboarding_events (event, created_at desc);

create table if not exists public.onboarding_followups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rule_key text not null,
  dedupe_key text not null unique,
  status text not null default 'queued',
  reason text,
  vachat_external_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint onboarding_followups_status_chk check (status in ('queued', 'sent', 'skipped', 'failed'))
);

create index if not exists onboarding_followups_org_idx
  on public.onboarding_followups (organization_id, created_at desc);

-- Multilingual tutorials: one optional row per language on top of the existing tutorial.
create table if not exists public.tutorial_localizations (
  id uuid primary key default gen_random_uuid(),
  tutorial_id uuid not null references public.tutorials(id) on delete cascade,
  language text not null,
  title text not null,
  description text,
  youtube_url text not null,
  status text not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tutorial_id, language),
  constraint tutorial_localizations_language_chk check (language in ('en', 'ml', 'hi', 'ta')),
  constraint tutorial_localizations_status_chk check (status in ('draft', 'published'))
);

alter table public.tutorials
  add column if not exists step_key text;

create index if not exists tutorials_step_key_idx
  on public.tutorials (step_key) where step_key is not null;

-- Per-rule WhatsApp follow-up templates: { "<rule_key>": { "name": "...", "language": "en" } }.
alter table public.platform_settings
  add column if not exists onboarding_followup_templates jsonb not null default '{}'::jsonb;

drop trigger if exists set_organization_onboarding_updated_at on public.organization_onboarding;
create trigger set_organization_onboarding_updated_at
  before update on public.organization_onboarding
  for each row execute function public.set_updated_at();

drop trigger if exists set_organization_onboarding_steps_updated_at on public.organization_onboarding_steps;
create trigger set_organization_onboarding_steps_updated_at
  before update on public.organization_onboarding_steps
  for each row execute function public.set_updated_at();

drop trigger if exists set_onboarding_followups_updated_at on public.onboarding_followups;
create trigger set_onboarding_followups_updated_at
  before update on public.onboarding_followups
  for each row execute function public.set_updated_at();

drop trigger if exists set_tutorial_localizations_updated_at on public.tutorial_localizations;
create trigger set_tutorial_localizations_updated_at
  before update on public.tutorial_localizations
  for each row execute function public.set_updated_at();

alter table public.organization_onboarding enable row level security;
alter table public.organization_onboarding_steps enable row level security;
alter table public.onboarding_events enable row level security;
alter table public.onboarding_followups enable row level security;
alter table public.tutorial_localizations enable row level security;

drop policy if exists organization_onboarding_member_read on public.organization_onboarding;
create policy organization_onboarding_member_read on public.organization_onboarding
  for select using (public.is_org_member(organization_id) or public.is_platform_admin());

drop policy if exists organization_onboarding_steps_member_read on public.organization_onboarding_steps;
create policy organization_onboarding_steps_member_read on public.organization_onboarding_steps
  for select using (public.is_org_member(organization_id) or public.is_platform_admin());

drop policy if exists onboarding_events_admin_read on public.onboarding_events;
create policy onboarding_events_admin_read on public.onboarding_events
  for select using (public.is_platform_admin());

drop policy if exists onboarding_followups_admin_read on public.onboarding_followups;
create policy onboarding_followups_admin_read on public.onboarding_followups
  for select using (public.is_platform_admin());

drop policy if exists tutorial_localizations_read on public.tutorial_localizations;
create policy tutorial_localizations_read on public.tutorial_localizations
  for select using (
    (status = 'published' and auth.uid() is not null)
    or public.is_platform_admin()
  );

revoke all on public.organization_onboarding from public, anon, authenticated;
revoke all on public.organization_onboarding_steps from public, anon, authenticated;
revoke all on public.onboarding_events from public, anon, authenticated;
revoke all on public.onboarding_followups from public, anon, authenticated;
revoke all on public.tutorial_localizations from public, anon, authenticated;

grant select on public.organization_onboarding to authenticated;
grant select on public.organization_onboarding_steps to authenticated;
grant select on public.onboarding_events to authenticated;
grant select on public.onboarding_followups to authenticated;
grant select on public.tutorial_localizations to authenticated;

grant all on public.organization_onboarding to service_role;
grant all on public.organization_onboarding_steps to service_role;
grant all on public.onboarding_events to service_role;
grant all on public.onboarding_followups to service_role;
grant all on public.tutorial_localizations to service_role;
