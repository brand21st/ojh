/** Example requests for the developer console. Safe to import in the browser. */

export type ConsoleIds = { orderId?: string; shipmentId?: string };

export type ConsolePreset = {
  id: string;
  label: string;
  hint: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  body?: Record<string, unknown>;
  idempotent?: boolean;
};

const ORDER = {
  customer: { name: "Asha Rao", phone: "9876543210" },
  shipping_address: { line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", pincode: "560001" },
  line_items: [{ title: "Notebook", quantity: 1, unit_price: 199, weight_grams: 300 }],
  payment_status: "PAID",
};

export const CONSOLE_PRESETS: ConsolePreset[] = [
  {
    id: "create-order",
    label: "Create order",
    hint: "Saves a test order. To test a failed booking, use PIN code 999999.",
    method: "POST",
    path: "/orders",
    body: ORDER,
    idempotent: true,
  },
  {
    id: "book",
    label: "Book shipment",
    hint: "Answers QUEUED, like live mode. Read the shipment next to see it BOOKED.",
    method: "POST",
    path: "/orders/{orderId}/book",
    body: { weight_grams: 500, length_cm: 20, width_cm: 15, height_cm: 5 },
    idempotent: true,
  },
  {
    id: "shipment",
    label: "Get shipment",
    hint: "Shows the booking status and barcode.",
    method: "GET",
    path: "/shipments/{shipmentId}",
  },
  {
    id: "advance",
    label: "Move tracking",
    hint: "Test mode only. Use IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERED, NDR or RTO. Test webhooks are sent too.",
    method: "POST",
    path: "/sandbox/shipments/{shipmentId}/advance",
    body: { status: "IN_TRANSIT" },
  },
  {
    id: "tracking",
    label: "Get tracking",
    hint: "Lists the tracking events for a shipment.",
    method: "GET",
    path: "/shipments/{shipmentId}/tracking",
  },
  {
    id: "label",
    label: "Download label",
    hint: "Returns a PDF. Test labels cannot be used for posting.",
    method: "GET",
    path: "/shipments/{shipmentId}/label",
  },
  {
    id: "rates",
    label: "Get shipping rate",
    hint: "Test mode returns made-up prices. A live key returns India Post's estimate.",
    method: "POST",
    path: "/rates",
    body: {
      destination_pincode: "560001",
      service: "SP_INLAND_PARCEL",
      weight_grams: 500,
      length_cm: 20,
      width_cm: 15,
      height_cm: 5,
    },
  },
  {
    id: "pincode",
    label: "Check PIN code",
    hint: "Looks up the city, state and post offices. This uses real data in test mode too.",
    method: "GET",
    path: "/pincodes/560001",
  },
  {
    id: "list-orders",
    label: "List orders",
    hint: "Lists your test orders, oldest change first.",
    method: "GET",
    path: "/orders?limit=10",
  },
  {
    id: "clear",
    label: "Clear test data",
    hint: "Deletes every test order and test shipment in this workspace. Real orders are not affected.",
    method: "DELETE",
    path: "/sandbox/data",
  },
];

export function fillPath(path: string, ids: ConsoleIds) {
  return path
    .replace("{orderId}", ids.orderId ?? "{orderId}")
    .replace("{shipmentId}", ids.shipmentId ?? "{shipmentId}");
}

/** Picks up IDs from a create, book, or read response so the next example can use them. */
export function idsFromResponse(body: unknown): ConsoleIds {
  const data = (body as { data?: Record<string, unknown> } | null)?.data;
  if (!data) return {};
  if (typeof data.cleared_orders === "number") return { orderId: undefined, shipmentId: undefined };
  const shipments = data.shipments as Array<{ id?: string }> | undefined;
  if (typeof data.order_number === "string" && Array.isArray(data.line_items)) {
    // A new order has no shipment yet, so an older shipment ID must not carry over.
    return { orderId: String(data.id), shipmentId: shipments?.at(-1)?.id };
  }
  const shipmentId = shipments?.[0]?.id;
  return shipmentId ? { shipmentId } : {};
}

export function codeSamples(input: {
  base: string;
  method: string;
  path: string;
  body?: unknown;
  idempotent?: boolean;
}) {
  const url = `${input.base}${input.path}`;
  const json = input.body === undefined ? null : JSON.stringify(input.body, null, 2);
  const curl = [
    `curl -X ${input.method} "${url}"`,
    `  -H "Authorization: Bearer $POSTBUS_API_KEY"`,
    ...(input.idempotent ? [`  -H "Idempotency-Key: your-unique-id"`] : []),
    // A single quote would end the shell string early, so it is written as '\''.
    ...(json ? [`  -H "Content-Type: application/json"`, `  -d '${json.replaceAll("'", "'\\''")}'`] : []),
  ].join(" \\\n");
  const headers = [
    `    Authorization: \`Bearer \${process.env.POSTBUS_API_KEY}\`,`,
    ...(input.idempotent ? [`    "Idempotency-Key": "your-unique-id",`] : []),
    ...(json ? [`    "Content-Type": "application/json",`] : []),
  ].join("\n");
  const node = `const response = await fetch("${url}", {
  method: "${input.method}",
  headers: {
${headers}
  },${json ? `\n  body: JSON.stringify(${json.replaceAll("\n", "\n  ")}),` : ""}
});
console.log(response.status, await response.${input.path.endsWith("/label") ? "arrayBuffer" : "json"}());`;
  const python = `import json, os, requests

response = requests.request(
    "${input.method}",
    "${url}",
    headers={
        "Authorization": "Bearer " + os.environ["POSTBUS_API_KEY"],${
          input.idempotent ? `\n        "Idempotency-Key": "your-unique-id",` : ""
        }
    },${json ? `\n    json=json.loads(${JSON.stringify(JSON.stringify(input.body))}),` : ""}
)
print(response.status_code, ${input.path.endsWith("/label") ? "len(response.content)" : "response.json()"})`;
  return [
    { label: "cURL", code: curl },
    { label: "Node.js", code: node },
    { label: "Python", code: python },
  ];
}
