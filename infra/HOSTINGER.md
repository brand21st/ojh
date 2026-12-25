# Hostinger VPS runbook

Postgres stays on Supabase (`https://hgacoeoovjxkzfbesmvl.supabase.co`). Do not install a second PostgreSQL on the VPS.

## Coolify (PostBus application)

| Field | Value |
| --- | --- |
| Dashboard | `http://89.116.34.166:8000` |
| Project UUID | `1tko9msc25imaecnzsmntip2` |
| Environment UUID | `phidg7utdwrrrebgpq2mm9am` |
| Application UUID | `mw9larpomkyonxzy1rk3h6jm` |

Local copy (gitignored): `coolify.local.json`. API access needs a token from Coolify → **Keys & Tokens** → **API tokens** ([Coolify API auth](https://coolify.io/docs/api/authorization)). There is no Coolify MCP in Cursor; use the dashboard or API with that token.

## Keep vachat.in separate

`vachat.in` and `www.vachat.in` are a different project. Do not change their nameservers, Cloudflare proxy, or `@` / `www` DNS records. PostBus must never be served on those hosts.

## Temporary PostBus hosts (until postbus.in)

Use only these names, all pointing at VPS `89.116.34.166`:

| Type | Name in Cloudflare | Hostname | Proxy |
| --- | --- | --- | --- |
| A | `postbus` | `postbus.vachat.in` | DNS only (grey cloud) |
| A | `www.postbus` | `www.postbus.vachat.in` | DNS only |
| A | `*.postbus` | `*.postbus.vachat.in` | DNS only |

Add those three records in **Cloudflare** → `vachat.in` → DNS. Hostinger’s zone is not public because Cloudflare is the nameserver.

In Coolify, attach the same three hosts to the **PostBus** app only. Do not add `vachat.in` or `www.vachat.in` there.

Set `NEXT_PUBLIC_APP_URL=https://postbus.vachat.in` and Supabase Auth redirect URLs to `https://postbus.vachat.in/auth/callback`. Switch to `postbus.in` when that domain is connected.

## Background jobs on Coolify

The `Dockerfile` image runs the web server only. Without a job runner, `Ship order`
writes a `background_jobs` row that nothing ever executes, and shipments sit in
`QUEUED` with no barcode, label or manifest. Set both:

| Variable | Value |
| --- | --- |
| `JOB_RUNNER` | `database` |
| `CRON_SECRET` | a long random string |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API |

`SUPABASE_SERVICE_ROLE_KEY` is not optional: jobs write across tenants and bypass RLS,
so without it every drain fails and shipments stay `QUEUED`.

Then add these scheduled tasks on the **same** PostBus web container (do not create a second Coolify application). Overlapping runs are safe: `claim_background_jobs` uses `FOR UPDATE SKIP LOCKED`. Keep frequency `* * * * *`. Do not raise `INDIA_POST_BOOKING_CONCURRENCY` or `INDIA_POST_BOOKING_BATCH_SIZE` in this phase.

| Lane | Command |
| --- | --- |
| Booking | `JOB_TYPES=shipment-booking node scripts/drain-jobs.mjs` |
| Labels | `JOB_TYPES=label-generation node scripts/drain-jobs.mjs` |
| Sales invoices | `JOB_TYPES=sales-invoice-issue node scripts/drain-jobs.mjs` |
| WhatsApp | `JOB_TYPES=vachat-notify,wati-notify node scripts/drain-jobs.mjs` (own lane: a bulk tracking sync can hold the Other lane for minutes) |
| Other | `JOB_TYPES=invoice-generation,tracking-sync,shopify-fulfillment,shopify-address-correction,wati-notify,vachat-notify,manifest-generation,manifest-email,manifest-whatsapp,webhook-processing,shopify-sync,woocommerce-sync,woocommerce-tracking,india-post-events,notifications,cleanup,reports node scripts/drain-jobs.mjs` |
| AI Accountant (`postbus-accounting-drain`, timeout 300) | `JOB_TYPES=accounting-rebuild,gst-draft node scripts/drain-jobs.mjs` (**not created yet on the live server**; until it is, books never update) |

`scripts/drain-jobs.mjs` appends `JOB_TYPES` as `?types=` on `POST /api/cron/jobs`. Unknown types are rejected. A job type that no enabled task lists is never claimed and waits in `QUEUED` with no error, so add every new job type to a lane here and in Coolify. Coolify rejects a command over 255 characters, so a full lane needs a second task. An untyped drain (`node scripts/drain-jobs.mjs` with no `JOB_TYPES`) still claims every due job.

The Other lane also imports WooCommerce orders, even when `JOB_TYPES` does not list `woocommerce-sync` or `woocommerce-tracking`. Those two types are taken off the main claim (that claim is oldest-first and a store-event backlog would block tracking) and run in a separate newest-first batch of 8. The same tick enqueues an incremental pull for each connected store not synced in the last 10 minutes, which covers stores whose webhooks are missing or dropped. A label-only or booking-only drain does not import WooCommerce.

A lane that lists `webhook-processing` also retries failed merchant webhooks. Each tick it queues at most one job per workspace with a delivery past its `next_attempt_at` (25 workspaces a tick), and none while that workspace already has one waiting or running.

Label-only and other-only drains run the rest pool at concurrency 4. A mixed untyped drain still runs `shipment-booking` first at booking concurrency (default 4), then remaining jobs at concurrency 2.

`POST /api/cron/jobs` requires `Authorization: Bearer $CRON_SECRET` and refuses to run
when `JOB_RUNNER=redis`. Verify with `GET /api/health`: `jobRunner` must be `database`
and `jobs` must be `Healthy`. `jobs: "Warning"` means the scheduled task is not running.

Duplicate CEPT booking on HTTP timeout remains a residual risk: the worker may retry after CEPT already accepted the article. Do not raise CEPT concurrency to compensate.

## Shipping label files on Coolify

New label PDFs are written to the container path `LABEL_STORAGE_PATH` (default `/data/labels`)
as `{organizationId}/{shipmentId}.pdf`. That directory is not public; merchants download
through `GET /api/v1/labels/:id/download`.

Before deploying a build that generates labels:

1. PostBus resource → Persistent Storage → add a volume with destination `/data/labels`.
2. Set `LABEL_STORAGE_PATH=/data/labels`.
3. Do not add a Traefik or Nginx alias for `/data/labels`.
4. The volume must be writable by the app process. If label jobs fail with permission
   denied, chown the volume to that user.
5. Keep the scheduled drain task on the same PostBus container so jobs see the mount.

## Shipping invoice files on Coolify

New invoice PDFs are written to `INVOICE_STORAGE_PATH` (default `/data/labels/invoices`)
as `{organizationId}/{invoiceId}.pdf`. That directory is not public; merchants download
through `GET /api/v1/invoices/:id/download`.

Invoices share the existing `/data/labels` volume so they survive container restarts.
Do not serve `/data/labels` or `/data/labels/invoices` on Traefik/Nginx.

If you later add a dedicated volume, set `INVOICE_STORAGE_PATH` to that destination
(for example `/data/invoices`) and keep the scheduled drain task on the same container.

Do not store invoice PDFs in Supabase Storage.

Historical objects in the private Supabase `labels` bucket are left in place. The download
API reads disk first, then falls back to that bucket. Manifests still use Supabase Storage.

Only use `JOB_RUNNER=redis` if you also deploy Redis and a second resource running
`npm run workers` from the same image. Never run both runners against one database —
each would execute the same job and book the article twice.

## Services on the VPS (bare-metal alternative to Coolify)

- Nginx reverse proxy
- Next.js (`npm run start`)
- Redis
- BullMQ workers (`npm run workers`)

## Deploy

1. Clone the repo to `/var/www/postbus`
2. Copy production env (never commit secrets). `INTEGRATION_ENCRYPTION_KEY` must be set; the app will not encrypt integration secrets in production without it.
3. Apply pending files in `supabase/migrations/` to the remote Supabase project
4. `npm ci && npm run build`
5. Install Redis and enable `infra/postbus-web.service` + `infra/postbus-workers.service`. `npm run workers` needs `tsx`, which is a production dependency.
6. Use `infra/nginx.conf.example` (`server_name` includes `*.postbus.in` and `*.postbus.vachat.in`)
7. Set Supabase Auth redirect URLs to `https://postbus.vachat.in/auth/callback` (or `https://postbus.in/auth/callback` after cutover) and Shopify callback to the matching `/api/v1/integrations/shopify/callback` URL

## Wildcard tracking hosts

Merchant tracking pages are served on `{subdomain}.postbus.vachat.in` now, and `{subdomain}.postbus.in` after cutover (rewritten to `/track`). Do not add a second Postgres instance.

The wildcard record name in Cloudflare is `*.postbus` (not `*`). For `postbus.in` later:

1. In Hostinger DNS, add a wildcard `A` record: `*` → the VPS public IP (keep apex/`www` as they are).
2. Issue a wildcard TLS certificate with DNS-01 (HTTP-01 cannot prove a wildcard).
3. Reload Nginx after the certificate is installed. `proxy_set_header Host $host` must stay so Next.js can read the merchant subdomain.

## Local development

Chrome and Edge resolve `*.localhost`. Visit `http://priya-stores.localhost:3000` while `npm run dev` is running.

If a machine does not resolve `*.localhost`, add a hosts entry:

```
127.0.0.1 priya-stores.localhost
```

Do not use `localhost:3000` for the customer page — that host stays the marketing site and merchant dashboard.

## Release notes for operators

- Recreate outgoing workspace webhook endpoints after deploy so they receive a recoverable signing secret. Existing endpoints keep delivering, but `X-PostBus-Signature` is omitted until they are rotated (`needsSecretRotation` on `GET /api/v1/webhooks`).
- India Post inbound webhooks still authenticate only by connection UUID in the URL. Do not treat that as a completed signing contract.
- `npm ci --omit=dev` is safe for workers because `tsx` is in `dependencies`.
