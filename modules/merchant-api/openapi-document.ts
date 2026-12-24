import { z } from "zod";
import { MERCHANT_ERROR_CODES } from "@/modules/merchant-api/errors";
import {
  merchantBookOrderSchema,
  merchantBulkOrdersSchema,
  merchantCreateOrderSchema,
  merchantOrderListQuery,
  merchantPatchOrderSchema,
  merchantRateSchema,
  merchantShipmentListQuery,
  sandboxAdvanceSchema,
} from "@/modules/merchant-api/schema";
import { WEBHOOK_ENVELOPE_VERSION } from "@/modules/webhooks/catalog";

type Json = Record<string, unknown>;

type RouteDoc = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  /** Permission the key needs. "any" means every valid key. */
  scope: string;
  purpose: string;
  /** Name of the response schema in `components.schemas`, or "pdf". */
  returns?: string;
  status?: number;
  body?: Json;
  bodyRequired?: boolean;
  query?: z.ZodObject;
  idempotent?: boolean;
  testOnly?: boolean;
};

/** The request schemas are generated from the validators the API runs, so they cannot drift apart. */
function requestSchema(schema: z.ZodType): Json {
  const json = z.toJSONSchema(schema, { io: "output", unrepresentable: "any" }) as Json;
  delete json.$schema;
  return tidy(json) as Json;
}

function tidy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => tidy(item));
  if (!value || typeof value !== "object") return value;
  const out: Json = {};
  for (const [key, item] of Object.entries(value as Json)) {
    // Zod's own integer bound is noise in public docs.
    if ((key === "maximum" || key === "minimum") && Math.abs(Number(item)) === Number.MAX_SAFE_INTEGER) continue;
    // Unknown fields are ignored on most routes, so do not claim they are rejected.
    if (key === "additionalProperties" && item === false) continue;
    out[key] = tidy(item);
  }
  if (Array.isArray(out.required) && out.properties) {
    // A field with a default may be left out of the request.
    const properties = out.properties as Record<string, Json>;
    out.required = (out.required as string[]).filter((name) => properties[name]?.default === undefined);
    if (!(out.required as string[]).length) delete out.required;
  }
  return out;
}

const WEBHOOK_BODY: Json = {
  type: "object",
  properties: {
    url: { type: "string", format: "uri", description: "Public HTTPS address." },
    description: { type: "string" },
    events: { type: "array", items: { type: "string" }, description: "Leave out to receive every event." },
  },
};

export const MERCHANT_V1_ROUTES: readonly RouteDoc[] = [
  { method: "GET", path: "/me", scope: "any", purpose: "Shows the key's mode, workspace name, permissions and capabilities. Never returns the secret.", returns: "Identity" },
  { method: "GET", path: "/meta/schema", scope: "any", purpose: "Lists fields, limits and allowed values." },
  {
    method: "POST",
    path: "/orders",
    scope: "orders:write",
    purpose: "Creates an order. Does not book it with India Post.",
    returns: "Order",
    status: 201,
    body: requestSchema(merchantCreateOrderSchema),
    bodyRequired: true,
    idempotent: true,
  },
  {
    method: "POST",
    path: "/orders/bulk",
    scope: "orders:write",
    purpose: "Creates up to 25 orders. Each row reports its own success or error.",
    returns: "BulkResult",
    body: requestSchema(merchantBulkOrdersSchema),
    bodyRequired: true,
    idempotent: true,
  },
  { method: "GET", path: "/orders", scope: "orders:read", purpose: "Lists orders, oldest change first.", returns: "OrderList", query: merchantOrderListQuery },
  { method: "GET", path: "/orders/{orderId}", scope: "orders:read", purpose: "Gets one order.", returns: "Order" },
  {
    method: "PATCH",
    path: "/orders/{orderId}",
    scope: "orders:write",
    purpose: "Changes the delivery address or weights before booking.",
    returns: "Order",
    body: requestSchema(merchantPatchOrderSchema),
    bodyRequired: true,
  },
  {
    method: "POST",
    path: "/orders/{orderId}/book",
    scope: "shipments:book",
    purpose: "Asks India Post to book the order. QUEUED means the request was accepted, not that it is booked.",
    returns: "Booking",
    status: 202,
    body: requestSchema(merchantBookOrderSchema),
    idempotent: true,
  },
  { method: "GET", path: "/shipments", scope: "shipments:read", purpose: "Lists shipments, oldest change first.", returns: "ShipmentList", query: merchantShipmentListQuery },
  { method: "GET", path: "/shipments/{shipmentId}", scope: "shipments:read", purpose: "Gets one shipment, with its barcode once booked.", returns: "Shipment" },
  { method: "GET", path: "/shipments/{shipmentId}/tracking", scope: "tracking:read", purpose: "Gets saved tracking events. May start a refresh if they are old.", returns: "Tracking" },
  { method: "GET", path: "/shipments/{shipmentId}/label", scope: "labels:read", purpose: "Downloads the label PDF. Returns 404 until the label exists.", returns: "pdf" },
  {
    method: "POST",
    path: "/rates",
    scope: "rates:read",
    purpose: "Gets India Post's estimated price for a parcel. A test key returns made-up prices.",
    returns: "Rate",
    body: requestSchema(merchantRateSchema),
    bodyRequired: true,
  },
  { method: "GET", path: "/pincodes/{pincode}", scope: "rates:read", purpose: "Finds the city, state and post offices for a PIN code.", returns: "Pincode" },
  { method: "GET", path: "/webhook-subscriptions", scope: "webhooks:read", purpose: "Lists webhook endpoints in the key's mode." },
  {
    method: "POST",
    path: "/webhook-subscriptions",
    scope: "webhooks:manage",
    purpose: "Adds an HTTPS endpoint in the key's mode. The signing secret is shown once.",
    status: 201,
    body: { ...WEBHOOK_BODY, required: ["url"] },
    bodyRequired: true,
  },
  { method: "GET", path: "/webhook-subscriptions/{subscriptionId}", scope: "webhooks:read", purpose: "Gets one endpoint, without its secret." },
  {
    method: "PATCH",
    path: "/webhook-subscriptions/{subscriptionId}",
    scope: "webhooks:manage",
    purpose: "Changes the URL, events, description or on/off state.",
    body: { ...WEBHOOK_BODY, properties: { ...(WEBHOOK_BODY.properties as Json), enabled: { type: "boolean" } } },
    bodyRequired: true,
  },
  { method: "DELETE", path: "/webhook-subscriptions/{subscriptionId}", scope: "webhooks:manage", purpose: "Turns the endpoint off. Delivery history is kept." },
  { method: "GET", path: "/webhook-subscriptions/{subscriptionId}/deliveries", scope: "webhooks:read", purpose: "Lists recent delivery attempts." },
  { method: "POST", path: "/webhook-subscriptions/{subscriptionId}/test", scope: "webhooks:manage", purpose: "Sends a webhook.test event.", status: 202 },
  { method: "POST", path: "/webhook-subscriptions/{subscriptionId}/rotate-secret", scope: "webhooks:manage", purpose: "Creates a new signing secret, shown once." },
  { method: "POST", path: "/webhook-subscriptions/{subscriptionId}/deliveries/{deliveryId}/retry", scope: "webhooks:manage", purpose: "Sends a failed delivery again.", status: 202 },
  {
    method: "POST",
    path: "/sandbox/shipments/{shipmentId}/advance",
    scope: "shipments:book",
    purpose: "Test keys only. Moves a test shipment to its next tracking status and sends test webhooks.",
    returns: "Shipment",
    body: requestSchema(sandboxAdvanceSchema),
    bodyRequired: true,
    testOnly: true,
  },
  { method: "DELETE", path: "/sandbox/data", scope: "orders:write", purpose: "Test keys only. Deletes all test orders and test shipments in the workspace.", testOnly: true },
];

const text = (description?: string): Json => ({ type: ["string", "null"], ...(description ? { description } : {}) });
const amount: Json = { type: ["number", "null"] };
const uuid: Json = { type: "string", format: "uuid" };
const time: Json = { type: ["string", "null"], format: "date-time" };
const ref = (name: string): Json => ({ $ref: `#/components/schemas/${name}` });
const object = (properties: Record<string, Json>): Json => ({ type: "object", properties });
const list = (name: string) => object({ items: { type: "array", items: ref(name) }, next_cursor: text("Pass this as cursor to get the next page.") });
const testFlag: Json = { type: "boolean", description: "Present and true on test data only." };

const RESPONSE_SCHEMAS: Record<string, Json> = {
  Identity: object({
    api_key: object({ id: text(), prefix: { type: "string" } }),
    organization: object({ name: { type: "string" } }),
    api_version: { const: "v1" },
    mode: { type: "string", enum: ["live", "test"] },
    scopes: { type: "array", items: { type: "string" } },
    capabilities: { type: "array", items: { type: "string" } },
  }),
  Address: object({
    name: text(), phone: text(), line1: text(), line2: text(), city: text(), state: text(), pincode: text(), country: text(),
  }),
  Order: object({
    id: uuid,
    order_number: text(),
    external_order_id: text("Your own order number."),
    source: { type: "string" },
    status: text("IMPORTED, READY, PROCESSING, BOOKED, SHIPPED, IN_TRANSIT, DELIVERED, FAILED or CANCELLED."),
    payment_status: text(),
    fulfillment_status: text(),
    total_amount: amount,
    amount_paid: amount,
    cod_amount: amount,
    extra_cod_charge: amount,
    india_post_service: text(),
    parcel_weight_mode: text(),
    parcel_weight_grams: amount,
    customer: object({ name: text(), phone: text(), email: text() }),
    shipping_address: ref("Address"),
    billing_address: ref("Address"),
    line_items: {
      type: "array",
      items: object({ id: text(), title: text(), sku: text(), quantity: amount, unit_price: amount, weight_grams: amount }),
    },
    shipments: { type: "array", items: object({ id: text(), status: text(), barcode: text(), tracking_number: text() }) },
    test: testFlag,
    created_at: time,
    updated_at: time,
  }),
  Shipment: object({
    id: uuid,
    order_id: text(),
    order_number: text(),
    status: text("QUEUED and BOOKING mean booking was requested. BOOKED means India Post confirmed it."),
    barcode: text("India Post article number."),
    tracking_number: text(),
    tracking_url: text(),
    service_code: text(),
    payment_mode: text(),
    cod_amount: amount,
    weight_grams: amount,
    length_cm: amount,
    width_cm: amount,
    height_cm: amount,
    booked_at: time,
    delivered_at: time,
    last_event_at: time,
    last_event_description: text(),
    test: testFlag,
    created_at: time,
    updated_at: time,
  }),
  OrderList: list("Order"),
  ShipmentList: list("Shipment"),
  BulkResult: object({
    results: {
      type: "array",
      items: object({
        index: { type: "integer" },
        success: { type: "boolean" },
        duplicate: { type: "boolean" },
        order: ref("Order"),
        error: object({ code: { type: "string" }, message: { type: "string" } }),
      }),
    },
  }),
  Booking: object({
    accepted: { type: "boolean" },
    state: { type: "string" },
    queued: { type: "integer" },
    skipped: { type: "array", items: {} },
    shipments: { type: "array", items: ref("Shipment") },
  }),
  Tracking: object({
    shipment_id: uuid,
    awb: text(),
    status: { type: "string" },
    tracking_url: text(),
    delivered: { type: "boolean" },
    last_updated_at: time,
    events: {
      type: "array",
      items: object({ event_code: text(), event_description: text(), office_name: text(), occurred_at: time, classification: text() }),
    },
    test: testFlag,
  }),
  Rate: object({
    provider: { const: "INDIA_POST" },
    mode: { type: "string", enum: ["live", "test"] },
    service: { type: "string" },
    source_pincode: { type: "string" },
    destination_pincode: { type: "string" },
    weight_grams: { type: "number" },
    chargeable_weight_grams: amount,
    currency: { const: "INR" },
    base_amount: amount,
    cod_charges: amount,
    tax_amount: amount,
    total_amount: amount,
    is_estimate: { const: true },
    calculated_at: { type: "string", format: "date-time" },
  }),
  Pincode: object({
    pincode: { type: "string" },
    found: { type: "boolean" },
    city: text(),
    state: text(),
    offices: { type: "array", items: { type: "object" } },
  }),
};

export function merchantOpenApiDocument() {
  return {
    openapi: "3.1.0",
    info: {
      title: "PostBus Merchant API",
      version: "v1",
      description:
        "Create India Post orders, book them, print labels and follow tracking. Start with a pb_test_ key: test orders are never sent to India Post. Creating an order does not book it. The same webhook can arrive more than once, so ignore event ids you have already handled.",
    },
    servers: [{ url: "https://www.postbus.in/api/merchant/v1", description: "Production" }],
    security: [{ bearerAuth: [] }],
    tags: ["Discovery", "Orders", "Shipments", "Rates", "Webhooks", "Test mode"].map((name) => ({ name })),
    paths: buildPaths(),
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "pb_test_… or pb_live_…" },
      },
      schemas: {
        ...RESPONSE_SCHEMAS,
        ErrorEnvelope: {
          type: "object",
          required: ["success", "error", "meta"],
          properties: {
            success: { const: false },
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: {
                  type: "string",
                  enum: Object.values(MERCHANT_ERROR_CODES),
                },
                message: { type: "string" },
              },
            },
            meta: {
              type: "object",
              properties: {
                request_id: { type: "string" },
                api_version: { const: "v1" },
              },
            },
          },
        },
        WebhookEnvelope: {
          type: "object",
          required: ["id", "type", "api_version", "created_at", "data"],
          properties: {
            id: { type: "string", examples: ["evt_00000000-0000-4000-8000-000000000000"] },
            type: {
              type: "string",
              enum: [
                "order.created",
                "order.updated",
                "shipment.booking_requested",
                "shipment.booked",
                "shipment.booking_failed",
                "tracking.updated",
                "shipment.out_for_delivery",
                "shipment.delivered",
                "shipment.exception",
                "webhook.test",
              ],
            },
            api_version: { const: WEBHOOK_ENVELOPE_VERSION },
            livemode: { type: "boolean", description: "false on test events. Not sent on live events." },
            created_at: { type: "string", format: "date-time" },
            data: { type: "object", additionalProperties: { type: "string" } },
          },
        },
      },
    },
    webhooks: {
      postbusEvent: {
        post: {
          summary: "Signed PostBus event",
          description:
            "PostBus POSTs the WebhookEnvelope. Signature is hex HMAC-SHA256 of timestamp + '.' + event id + '.' + raw body, sent as X-PostBus-Signature: v1=<hex>. Compare in constant time. Reject timestamps older than 5 minutes. Deduplicate on id.",
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/WebhookEnvelope" } } },
          },
          responses: { "200": { description: "Acknowledge receipt." } },
        },
      },
    },
  };
}

/** Strings are always quoted, so dates, "200" and "yes" stay strings in every YAML parser. */
function yamlKey(key: string) {
  return /^[a-z_][a-z0-9_]*$/i.test(key) && !/^(null|true|false|yes|no|on|off|y|n)$/i.test(key) ? key : JSON.stringify(key);
}

function toYaml(value: unknown, indent = 0): string {
  const pad = "  ".repeat(indent);
  const nested = (item: unknown) => {
    if (!item || typeof item !== "object") return ` ${JSON.stringify(item ?? null)}`;
    if (!Object.keys(item).length) return Array.isArray(item) ? " []" : " {}";
    return null;
  };
  if (Array.isArray(value)) {
    return value.map((item) => `\n${pad}-${nested(item) ?? ` ${toYaml(item, indent + 1).trimStart()}`}`).join("");
  }
  return Object.entries(value as Json)
    .filter(([, item]) => item !== undefined)
    .map(([key, item]) => `\n${pad}${yamlKey(key)}:${nested(item) ?? toYaml(item, indent + 1)}`)
    .join("");
}

export function merchantOpenApiYaml() {
  return `${toYaml(merchantOpenApiDocument()).trimStart()}\n`;
}

function tagFor(path: string) {
  if (path.startsWith("/sandbox")) return "Test mode";
  if (path.startsWith("/webhook")) return "Webhooks";
  if (path === "/rates" || path.startsWith("/pincodes")) return "Rates";
  if (path.startsWith("/shipments") || path.endsWith("/book")) return "Shipments";
  return path.startsWith("/orders") ? "Orders" : "Discovery";
}

function operationId(route: RouteDoc) {
  const words = route.path.replace(/[{}]/g, "").split(/[^a-zA-Z]+/).filter(Boolean);
  return route.method.toLowerCase() + words.map((word) => word[0].toUpperCase() + word.slice(1)).join("");
}

function parametersFor(route: RouteDoc): Json[] {
  const inPath = [...route.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => ({
    in: "path",
    name,
    required: true,
    schema: name === "pincode" ? { type: "string", pattern: "^[1-9]\\d{5}$" } : uuid,
  }));
  const properties = route.query ? (requestSchema(route.query).properties as Record<string, Json>) : {};
  const inQuery = Object.entries(properties).map(([name, schema]) => ({ in: "query", name, required: false, schema }));
  const header = route.idempotent
    ? [
        {
          in: "header",
          name: "Idempotency-Key",
          required: true,
          description: "Your unique ID for this request. Send the same value when you retry.",
          schema: { type: "string", maxLength: 128 },
        },
      ]
    : [];
  return [...inPath, ...inQuery, ...header];
}

function buildPaths() {
  const paths: Record<string, Record<string, unknown>> = {};
  const error = (description: string) => ({
    description,
    content: { "application/json": { schema: ref("ErrorEnvelope") } },
  });
  for (const route of MERCHANT_V1_ROUTES) {
    const parameters = parametersFor(route);
    const success =
      route.returns === "pdf"
        ? { description: "Label PDF.", content: { "application/pdf": { schema: { type: "string", format: "binary" } } } }
        : {
            description: "Success.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["success", "data", "meta"],
                  properties: {
                    success: { const: true },
                    data: route.returns ? ref(route.returns) : {},
                    meta: object({ request_id: { type: "string" }, api_version: { const: "v1" } }),
                  },
                },
              },
            },
          };
    paths[route.path] ??= {};
    paths[route.path][route.method.toLowerCase()] = {
      tags: [tagFor(route.path)],
      operationId: operationId(route),
      summary: route.purpose,
      description: route.scope === "any" ? "Works with any valid key." : `Needs the ${route.scope} permission.`,
      ...(parameters.length ? { parameters } : {}),
      ...(route.body
        ? {
            requestBody: {
              required: Boolean(route.bodyRequired),
              content: { "application/json": { schema: route.body } },
            },
          }
        : {}),
      responses: {
        [String(route.status ?? 200)]: success,
        "401": error("The API key is missing or not valid."),
        "403": error("The key lacks this permission, or access is off for this workspace."),
        ...(route.path.includes("{") || route.testOnly ? { "404": error("Not found in this workspace and mode.") } : {}),
        ...(route.body ? { "422": error("Something in the request is not valid.") } : {}),
        "429": error("Too many requests. Wait for the number of seconds in Retry-After."),
      },
    };
  }
  return paths;
}
