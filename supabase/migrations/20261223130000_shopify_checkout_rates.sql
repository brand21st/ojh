-- Live India Post rates at Shopify checkout: one settings object per installed store.
-- Null means the merchant never turned it on. The table is already service_role only.
alter table public.shopify_app_installations
  add column if not exists checkout_rates jsonb;

comment on column public.shopify_app_installations.checkout_rates is
  'Checkout rate settings {enabled, services, handlingFee, roundTo}; validated by modules/shopify/checkout-rates.ts.';
