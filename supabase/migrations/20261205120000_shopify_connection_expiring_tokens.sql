alter table public.shopify_connections
  add column if not exists encrypted_refresh_token text,
  add column if not exists token_expires_at timestamptz,
  add column if not exists refresh_token_expires_at timestamptz;

comment on column public.shopify_connections.encrypted_refresh_token is
  'Refresh token for expiring offline Admin API access on custom-app connections.';
comment on column public.shopify_connections.token_expires_at is
  'When the stored Shopify Admin access token expires. Null for legacy non-expiring tokens.';
comment on column public.shopify_connections.refresh_token_expires_at is
  'When the Shopify refresh token expires (typically 90 days).';
