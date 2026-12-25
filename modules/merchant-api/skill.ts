import { MERCHANT_V1_ROUTES } from "@/modules/merchant-api/openapi-document";
import { MERCHANT_BULK_MAX_ROWS, MERCHANT_PAGE_MAX, MERCHANT_RATE_LIMITS } from "@/modules/merchant-api/rate-limit";
import { SANDBOX_FAIL_PINCODE, SANDBOX_MAX_ORDERS } from "@/modules/merchant-api/sandbox-limits";
import { SANDBOX_ADVANCE_STATUSES } from "@/modules/merchant-api/schema";
import { MERCHANT_WEBHOOK_EVENTS } from "@/modules/webhooks/catalog";

export const POSTBUS_SKILL_PATH = "/developers/postbus-skill.md";
export const POSTBUS_SKILL_URL = `https://www.postbus.in${POSTBUS_SKILL_PATH}`;

const FRONTMATTER = `---
name: postbus
description: Build, fix or review code that uses the PostBus Merchant API to ship parcels with India Post. Use it to create orders, book shipments, download labels, track parcels, get shipping rates, check PIN codes or receive PostBus webhooks, and whenever code mentions PostBus, postbus.in, pb_test_ or pb_live_ keys.
---`;

function routeTable() {
  const rows = MERCHANT_V1_ROUTES.map(
    (route) =>
      `| ${route.method} | \`${route.path}\` | ${route.scope === "any" ? "any key" : `\`${route.scope}\``} | ${route.purpose}${
        route.idempotent ? " Needs `Idempotency-Key`." : ""
      } |`
  );
  return ["| Method | Path | Permission | What it does |", "| --- | --- | --- | --- |", ...rows].join("\n");
}

function eventList() {
  return MERCHANT_WEBHOOK_EVENTS.map((event) => `\`${event}\``).join(", ");
}

/**
 * One file an AI coding tool can load as a skill, or a chat tool can read as an attachment.
 * Routes, limits and events come from the code the API runs, so the file cannot drift from it.
 */
export function postbusSkillMarkdown() {
  const { generalPerKey, generalPerOrg, bookingPerKey, ratesPerOrg, pincodesPerOrg } = MERCHANT_RATE_LIMITS;
  return `${FRONTMATTER}

# PostBus Merchant API

PostBus books India Post parcels for online sellers. This API creates orders, books them, returns labels and tracking, and sends webhooks.

- Base URL: \`https://www.postbus.in/api/merchant/v1\`
- Exact request and response fields: https://www.postbus.in/developers/openapi.json
- Guides: https://www.postbus.in/developers

Read openapi.json before you write request code. If a route or field is not in it, it does not exist. Do not guess.

## Rules

1. Call the API from a server only. Never put a key in a browser, mobile app, spreadsheet cell, log or repository. Read it from \`POSTBUS_API_KEY\`.
2. Never ask the user to paste a key into the chat. Ask them to set the environment variable.
3. Build with a \`pb_test_\` key. A \`pb_live_\` key makes real India Post bookings. Do not book with a live key unless the user clearly asks for it.
4. Creating an order does not book it. Keep "create" and "book" as separate steps, and never book automatically after creating unless the user asks for that.
5. A shipment is booked when \`booked_at\` is set. An accepted booking request, or a status of \`QUEUED\` or \`BOOKING\`, is not a booking.
6. Send \`Idempotency-Key\` on the routes that need it, and reuse the same value when you retry the same request.
7. Do not send an organization or workspace ID. The key decides the workspace.

## Requests and responses

Send \`Authorization: Bearer <key>\` and, with a body, \`Content-Type: application/json\`. Field names are snake_case. Money is in rupees, weight in grams and size in centimetres.

Success: \`{ "success": true, "data": { ... }, "meta": { "request_id": "...", "api_version": "v1" } }\`

Error: \`{ "success": false, "error": { "code": "...", "message": "...", "details": [{ "field": "...", "message": "..." }] }, "meta": { ... } }\`

Labels are the exception: a successful label request returns a PDF, not JSON. Log \`meta.request_id\` with every error so PostBus support can find the request.

## Endpoints

${routeTable()}

There is no route to delete or cancel an order. Do that in the PostBus dashboard.

## Main flow

### 1. Check the key

\`GET /me\` returns the key's \`mode\` (\`test\` or \`live\`) and \`scopes\`. Call it once when the app starts and stop if the mode is not the one you expect.

### 2. Create the order

\`\`\`http
POST /orders
Idempotency-Key: create:ERP-1001

{
  "external_order_id": "ERP-1001",
  "customer": { "name": "Asha Rao", "phone": "9876543210" },
  "shipping_address": {
    "line1": "12 MG Road",
    "city": "Bengaluru",
    "state": "Karnataka",
    "pincode": "560001"
  },
  "payment_status": "COD",
  "line_items": [
    { "title": "Notebook", "sku": "NB-1", "quantity": 1, "unit_price": 199, "weight_grams": 400 }
  ]
}
\`\`\`

- \`phone\` must be a 10-digit Indian mobile number that starts with 6, 7, 8 or 9.
- \`pincode\` must be a string of 6 digits.
- Each line item needs \`quantity\`, and \`title\` or \`product_id\`.
- \`external_order_id\` is your own order number. Sending the same one again returns the first order instead of making a second.
- \`payment_status\` decides what India Post collects from the customer:
  - \`COD\`: the full order total.
  - \`PARTIAL\` with \`amount_paid\`: the rest of the total.
  - \`PAID\`, \`PENDING\` or left out: nothing. For a cash on delivery order, always send \`COD\`.

Save \`data.id\`. The other order routes need it.

For many orders, use \`POST /orders/bulk\` with \`{ "orders": [ ... ] }\`, up to ${MERCHANT_BULK_MAX_ROWS} at a time. It returns 200 even when some rows fail, so check \`success\` on every item in \`data.results\`.

To fix an address or weight before booking, use \`PATCH /orders/{orderId}\`. A weight change needs both \`parcel_weight_mode\` and \`line_items\`.

### 3. Book it

\`\`\`http
POST /orders/{orderId}/book
Idempotency-Key: book:{orderId}:1

{ "weight_grams": 500, "length_cm": 20, "width_cm": 15, "height_cm": 5 }
\`\`\`

HTTP 202 means the request was accepted. Save \`data.shipments[0].id\`. If \`data.shipments\` is empty, nothing was queued: show \`data.skipped\` to the user and do not mark the order as booked.

### 4. Wait for India Post

Best: listen for the \`shipment.booked\` and \`shipment.booking_failed\` webhooks.

Without webhooks, read \`GET /shipments/{shipmentId}\` every 10 to 15 seconds:

- \`booked_at\` is set: booked. \`barcode\` is the India Post article number.
- \`status\` is \`FAILED\`: not booked. Fix the cause, then book again with a new Idempotency-Key, such as \`book:{orderId}:2\`. The old key returns the old answer.
- \`status\` is \`RECOVERY_REQUIRED\`: PostBus is checking whether India Post accepted it. Do not book again. Ask the user to check the PostBus dashboard.
- Anything else: keep waiting. After 5 minutes, check less often.

Do not wait for \`status\` to equal \`BOOKED\`. It moves on to label and tracking statuses soon after booking, so you can miss it.

### 5. Get the label

\`GET /shipments/{shipmentId}/label\` returns a PDF. A 404 soon after booking means the label is not ready yet. Try again after a few seconds.

### 6. Follow tracking

Use the \`tracking.updated\`, \`shipment.out_for_delivery\`, \`shipment.delivered\` and \`shipment.exception\` webhooks. \`GET /shipments/{shipmentId}/tracking\` returns saved events, so calling it every few seconds does not make them newer. Send customers \`tracking_url\`.

## Lists and syncing

\`GET /orders\` and \`GET /shipments\` return \`data.items\` and \`data.next_cursor\`, oldest change first, with \`limit\` up to ${MERCHANT_PAGE_MAX}. Pass \`next_cursor\` as \`cursor\` until it is null. Use \`updated_since\` with an ISO time to get only recent changes. Run this once an hour or so to catch missed webhooks.

## Rates and PIN codes

- \`POST /rates\` needs \`destination_pincode\`, \`weight_grams\`, \`length_cm\`, \`width_cm\` and \`height_cm\`. Show \`data.total_amount\`, and call it an estimate. India Post decides the final charge.
- \`GET /pincodes/{pincode}\` returns \`found\`, \`city\` and \`state\`. \`found: false\` means the PIN code does not exist. A 503 means the lookup is down, so do not reject the address.

## Webhooks

Events: ${eventList()}.

Add an endpoint with \`POST /webhook-subscriptions\` and \`{ "url": "https://..." }\`. The signing secret is shown once. Save it as \`POSTBUS_WEBHOOK_SECRET\`. The URL must be public HTTPS, and it gets test or live events depending on the key that created it.

Body: \`{ "id": "evt_...", "type": "shipment.booked", "api_version": "...", "created_at": "...", "data": { "order_id": "...", "external_order_id": "...", "shipment_id": "...", "awb": "...", "status": "BOOKED" } }\`. Empty fields in \`data\` are left out. Test events also have \`"livemode": false\`.

Check every signature against the raw body, before parsing the JSON:

\`\`\`js
import { createHmac, timingSafeEqual } from "node:crypto";

export function isFromPostBus(secret, headers, rawBody) {
  const timestamp = headers["x-postbus-timestamp"]; // milliseconds
  const eventId = headers["x-postbus-event-id"];
  const signature = String(headers["x-postbus-signature"] ?? "").replace(/^v1=/, "");
  const age = Math.abs(Date.now() - Number(timestamp));
  if (!Number.isFinite(age) || age > 5 * 60 * 1000) return false;
  const expected = createHmac("sha256", secret).update(\`\${timestamp}.\${eventId}.\${rawBody}\`).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}
\`\`\`

- Reply with a 2xx within 10 seconds, then do slow work in the background.
- The same event can arrive more than once, and events can arrive out of order. Save each \`id\` and skip ones you have handled.
- PostBus retries on timeouts, 408, 429 and 5xx, up to 6 attempts. Any other 4xx stops the retries.

## Errors

| HTTP | Code | What to do |
| --- | --- | --- |
| 401 | \`INVALID_API_KEY\`, \`API_KEY_REVOKED\`, \`API_KEY_EXPIRED\` | Stop. Ask the user to check the key. |
| 403 | \`INSUFFICIENT_SCOPE\` | The key lacks the permission in the endpoint table. |
| 403 | \`MERCHANT_API_DISABLED\` | Live access is off for this workspace. Ask PostBus support. Test keys still work. |
| 404 | \`RESOURCE_NOT_FOUND\` | Wrong ID, or a test ID used with a live key. |
| 409 | \`IDEMPOTENCY_CONFLICT\` | The Idempotency-Key was used with a different body, or the first request is still running. |
| 409 | \`BOOKING_NOT_ALLOWED\` | The order cannot be booked or changed now. Show the message. |
| 409 | \`DUPLICATE_ORDER\` | It conflicts with something that already exists. Read it before you retry. |
| 422 | \`VALIDATION_ERROR\` | Fix the fields in \`error.details\`. Do not retry the same body. |
| 429 | \`RATE_LIMIT_EXCEEDED\` | Wait for \`Retry-After\` seconds, or 60 if it is missing. |
| 500, 503 | \`INTERNAL_ERROR\`, \`UPSTREAM_SERVICE_UNAVAILABLE\` | Retry with growing waits and the same Idempotency-Key. |

Limits per minute: ${generalPerKey.limit} requests per key, ${generalPerOrg.limit} per workspace, ${bookingPerKey.limit} bookings per key, ${ratesPerOrg.limit} live rate requests and ${pincodesPerOrg.limit} PIN code lookups per workspace.

An Idempotency-Key can be up to 128 characters and is remembered for 72 hours.

## Test mode

A test key uses the same URL and routes, but never touches real orders or India Post.

- Failed booking: use PIN code \`${SANDBOX_FAIL_PINCODE}\`.
- Move tracking: \`POST /sandbox/shipments/{shipmentId}/advance\` with \`{ "status": "DELIVERED" }\`. Allowed: ${SANDBOX_ADVANCE_STATUSES.map((status) => `\`${status}\``).join(", ")}.
- Clear test data: \`DELETE /sandbox/data\`. A workspace can hold ${SANDBOX_MAX_ORDERS} test orders.
- Test barcodes start with \`TT\`, and \`tracking_url\` is null.
- Rates are made up. PIN code lookups are real.

## Before you say it is done

Run these with a test key and show the user the results:

1. Create an order, book it, and read it back until \`booked_at\` is set.
2. Send the same create request twice and confirm there is only one order.
3. Book an order to PIN code \`${SANDBOX_FAIL_PINCODE}\` and confirm the app shows the failure.
4. Download the label PDF.
5. If webhooks are used, send a wrong signature and the same event twice. The first must be rejected and the second ignored.
6. Search the code and logs for \`pb_test_\` and \`pb_live_\`. No real key may appear.

To go live, the user connects India Post in PostBus, creates a live key, swaps the key on the server and adds the webhook URL again with the live key. The first live booking is real, so let the user start it.
`;
}
