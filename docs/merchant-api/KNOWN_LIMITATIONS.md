# Known limitations and unverified items

- Bulk import is synchronous, max 25 rows. The cap is a safety limit, not a measured production benchmark.
- Rate limits use Postgres counters; they were not load-tested at multi-region scale.
- Cursor pagination uses `updated_at,id`. Clock skew is possible but ordering is stable per database timestamps.
- Tracking freshness is 15 minutes plus an async enqueue; clients must poll if webhooks are not enabled.
- Official labels exist only after PostBus has stored a PDF.
- Outbound merchant webhooks are implemented in this expansion but **default closed**. Empty `MERCHANT_WEBHOOKS_ORG_ALLOWLIST` delivers nothing.
- Webhook delivery is at-least-once. Merchants must deduplicate on event `id`.
- `label.generated` and `manifest.generated` remain catalog leftovers and are not emitted.
- `shipment.exception` is not a database status; payloads use `NDR` or `RTO`.
- Legacy `api_keys` rows (SHA-256, no `lookup_id`) cannot call Merchant API.
- `createManualOrder` may leave an orphan order if `external_order_id` unique insert races; sequential retries return the winner.
- Google Apps Script is a documented example, not a hosted integration.
- There are no native Zapier, Make, or n8n plugins.
- Test mode checks requests with the live validators but does not check stock, contracts, barcodes or billing. A test booking that works can still fail in live mode.
- Test rates are made up. Live rates need a connected India Post account and `INDIA_POST_TARIFF_QUOTES_ENABLED`.
- `MERCHANT_API_ORG_ALLOWLIST=*` and `MERCHANT_WEBHOOKS_ORG_ALLOWLIST=*` open live access to every workspace. Test mode is open unless `MERCHANT_API_ENABLED=false` or `MERCHANT_API_SANDBOX_ENABLED=false`.
- The API cannot cancel orders or shipments, create manifests, or manage products.
- Migration `20261224090000_developer_portal_sandbox.sql` must run before this code is deployed.
