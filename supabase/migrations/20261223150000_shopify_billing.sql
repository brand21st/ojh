-- Plans paid through Shopify: links a workspace's subscription to its Shopify app subscription.
-- Null for every plan paid on postbus.in. Writes stay service_role only, like the rest of the table.
alter table public.subscriptions
  add column if not exists shopify_subscription_id text;

create unique index if not exists subscriptions_shopify_subscription_id_uidx
  on public.subscriptions (shopify_subscription_id)
  where shopify_subscription_id is not null;

comment on column public.subscriptions.shopify_subscription_id is
  'Shopify AppSubscription gid. When set, Shopify charges the merchant every 30 days; see lib/shopify-app/billing.ts.';
