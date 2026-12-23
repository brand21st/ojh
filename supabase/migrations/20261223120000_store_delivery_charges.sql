-- Per-store delivery charge, free delivery amount and extra COD fee.
-- Additive only. '{}' means the store charges nothing for delivery, as before.

alter table public.storefront_settings add column if not exists delivery jsonb not null default '{}'::jsonb;

comment on column public.storefront_settings.delivery is
  'Delivery charges in rupees: { version, charge, freeAbove, codFee }. Empty = no charges.';
