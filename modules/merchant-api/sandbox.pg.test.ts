import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPgSupabase } from "@/modules/merchant-api/sandbox.testkit";

const holder = vi.hoisted(() => ({ client: null as unknown, tables: [] as string[] }));
vi.mock("@/lib/supabase/admin", () => ({ hasAdminClient: () => true, createAdminClient: () => holder.client }));
vi.mock("@/modules/merchant-api/rate-limit", async (original) => ({
  ...(await original<typeof import("@/modules/merchant-api/rate-limit")>()),
  consumeMerchantRate: async () => ({ remaining: 1, limit: 1 }),
}));
// The PIN code directory is a live web service, so it is replaced here.
vi.mock("@/lib/india-post/pincode-directory", async (original) => ({
  ...(await original<typeof import("@/lib/india-post/pincode-directory")>()),
  lookupPincodeWithAvailability: async (pincode: string) =>
    pincode === "560001"
      ? { answered: true, offices: [{ name: "Bangalore G.P.O.", city: "Bengaluru", state: "Karnataka" }] }
      : { answered: pincode !== "560002", offices: [] },
}));
vi.mock("@/modules/jobs/service", () => ({ createBackgroundJob: async () => ({}) }));
vi.mock("@/lib/security/crypto", async (original) => ({
  ...(await original<typeof import("@/lib/security/crypto")>()),
  decryptSecret: () => "secret",
}));

import { CONSOLE_PRESETS, fillPath, idsFromResponse, type ConsoleIds } from "@/modules/merchant-api/console-presets";
import { runConsoleRequest } from "@/modules/merchant-api/console";
import { listMerchantApiLogs } from "@/modules/merchant-api/logs";
import { SANDBOX_FAIL_PINCODE } from "@/modules/merchant-api/sandbox";
import { fanOutWebhookEvents } from "@/modules/webhooks/deliver";

const orgA = "40000000-0000-4000-8000-00000000000a";
const orgB = "40000000-0000-4000-8000-00000000000b";
let db: PGlite;

// Request bodies vary per test, so the console result is read as loose JSON here.
/* eslint-disable @typescript-eslint/no-explicit-any */
async function call(method: string, path: string, body?: unknown, org = orgA, idempotencyKey?: string): Promise<any> {
  return runConsoleRequest(
    holder.client as never,
    { organizationId: org, organizationName: "Shop", userId: "u" },
    { method, path, body, idempotencyKey: idempotencyKey ?? (method === "POST" ? crypto.randomUUID() : undefined) }
  );
}

function order(pincode = "560001", external?: string) {
  return {
    ...(external ? { external_order_id: external } : {}),
    customer: { name: "Asha Rao", phone: "9876543210" },
    shipping_address: { line1: "12 MG Road", city: "Bengaluru", state: "Karnataka", pincode },
    line_items: [{ title: "Notebook", quantity: 2, unit_price: 199 }],
    payment_status: "COD",
  };
}

async function booked() {
  const created = await call("POST", "/orders", order());
  const result = await call("POST", `/orders/${created.body.data.id}/book`, {});
  return { orderId: created.body.data.id as string, shipmentId: result.body.data.shipments[0].id as string, result };
}

describe("Merchant API test mode", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table organizations(id uuid primary key);
      create table webhook_endpoints(id uuid primary key default gen_random_uuid(), organization_id uuid, url text,
        events text[] not null default '{}', is_active boolean not null default true);
      create table webhook_events(id uuid primary key, organization_id uuid, event_type text, resource_type text,
        resource_id uuid, dedupe_key text unique, payload jsonb, status text, created_at timestamptz default now());
      create table webhook_deliveries(id uuid primary key default gen_random_uuid(), organization_id uuid, endpoint_id uuid,
        event text, event_id text, payload jsonb, status text, attempt_count int);
      create table merchant_api_request_logs(id uuid primary key default gen_random_uuid(), organization_id uuid, api_key_id uuid,
        endpoint text, method text, response_status int, duration_ms int, request_id text, created_at timestamptz default now());
      create table idempotency_keys(id uuid primary key default gen_random_uuid(), organization_id uuid, key text,
        request_hash text, response jsonb, operation text, processing_state text, expires_at timestamptz, unique(organization_id, key));
      insert into organizations values ('${orgA}'), ('${orgB}');
    `);
    const sql = readFileSync("supabase/migrations/20261224090000_developer_portal_sandbox.sql", "utf8");
    await db.exec(sql);
    await db.exec(sql); // safe to run twice
    holder.client = createPgSupabase(db, holder.tables);
  }, 60_000);
  afterAll(() => db.close());
  beforeEach(async () => {
    holder.tables.length = 0;
    await db.exec("delete from merchant_sandbox_objects; delete from webhook_events; delete from webhook_endpoints;");
  });
  afterEach(() => {
    delete process.env.MERCHANT_API_SANDBOX_ENABLED;
    delete process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST;
  });

  it("runs create, book, track, deliver and label without touching a live table", async () => {
    const { orderId, shipmentId, result } = await booked();
    expect(result.status).toBe(202);
    expect(result.body.data.shipments[0].status).toBe("QUEUED");

    const read = await call("GET", `/orders/${orderId}`);
    expect(read.body.data).toMatchObject({ status: "BOOKED", total_amount: 398, cod_amount: 398, test: true });
    expect(read.body.data.shipments[0].barcode).toMatch(/^TT\d{9}IN$/);

    expect((await call("POST", `/sandbox/shipments/${shipmentId}/advance`, { status: "DELIVERED" })).status).toBe(200);
    const tracking = await call("GET", `/shipments/${shipmentId}/tracking`);
    expect(tracking.body.data).toMatchObject({ delivered: true, tracking_url: null });
    expect(tracking.body.data.events).toHaveLength(2);

    const label = await call("GET", `/shipments/${shipmentId}/label`);
    expect(Buffer.from(label.pdf_base64, "base64").subarray(0, 4).toString()).toBe("%PDF");

    const allowed = ["merchant_sandbox_objects", "webhook_events", "merchant_api_request_logs", "idempotency_keys"];
    expect(holder.tables.filter((table) => !allowed.includes(table))).toEqual([]);
  });

  it("does not double book, even when two calls race", async () => {
    const created = await call("POST", "/orders", order());
    const path = `/orders/${created.body.data.id}/book`;
    const results = await Promise.all([call("POST", path, {}), call("POST", path, {})]);
    expect(results.map((row) => row.status)).toEqual([202, 202]);
    const { rows } = await db.query("select 1 from merchant_sandbox_objects where kind = 'shipment'");
    expect(rows).toHaveLength(1);
  });

  it("fails booking for the failure PIN code and allows booking again", async () => {
    const created = await call("POST", "/orders", order(SANDBOX_FAIL_PINCODE));
    await call("POST", `/orders/${created.body.data.id}/book`, {});
    expect((await call("GET", `/orders/${created.body.data.id}`)).body.data.status).toBe("FAILED");
    expect((await call("POST", `/orders/${created.body.data.id}/book`, {})).status).toBe(202);
  });

  it("returns the first order for a repeated external_order_id and replays idempotent calls", async () => {
    const first = await call("POST", "/orders", order("560001", "ERP-1"));
    const second = await call("POST", "/orders", order("560001", "ERP-1"));
    expect(second.body.data.id).toBe(first.body.data.id);
    const a = await call("POST", "/orders", order(), orgA, "same-key");
    const b = await call("POST", "/orders", order(), orgA, "same-key");
    expect(b.body.data.id).toBe(a.body.data.id);
  });

  it("keeps workspaces apart", async () => {
    const { orderId, shipmentId } = await booked();
    expect((await call("GET", `/orders/${orderId}`, undefined, orgB)).status).toBe(404);
    expect((await call("GET", `/shipments/${shipmentId}/label`, undefined, orgB)).status).toBe(404);
    expect((await call("GET", "/orders", undefined, orgB)).body.data.items).toEqual([]);
    await call("DELETE", "/sandbox/data", undefined, orgB);
    expect((await call("GET", `/orders/${orderId}`)).status).toBe(200);
    expect((await call("DELETE", "/sandbox/data")).body.data.cleared_orders).toBe(1);
  });

  it("pages through orders and rejects a forged cursor", async () => {
    for (let index = 0; index < 3; index += 1) await call("POST", "/orders", order());
    const first = await call("GET", "/orders?limit=2");
    expect(first.body.data.items).toHaveLength(2);
    const next = await call("GET", `/orders?limit=2&cursor=${first.body.data.next_cursor}`);
    expect(next.body.data.items).toHaveLength(1);
    const forged = Buffer.from(JSON.stringify({ u: "x,organization_id.neq.1", i: "y" })).toString("base64url");
    expect((await call("GET", `/orders?cursor=${forged}`)).status).toBe(422);
  });

  it("sends test events only to test endpoints", async () => {
    process.env.MERCHANT_WEBHOOKS_ORG_ALLOWLIST = "*";
    await db.exec(`insert into webhook_endpoints(organization_id, url, mode) values
      ('${orgA}', 'https://live.example.com', 'live'), ('${orgA}', 'https://test.example.com', 'test');`);
    await booked();
    await fanOutWebhookEvents(holder.client as never, orgA);
    const { rows } = await db.query<{ url: string; event: string; payload: { livemode: boolean } }>(
      "select e.url, d.event, d.payload from webhook_deliveries d join webhook_endpoints e on e.id = d.endpoint_id"
    );
    expect(rows.map((row) => row.event).sort()).toEqual(["order.created", "shipment.booked", "shipment.booking_requested"]);
    expect(rows.every((row) => row.url === "https://test.example.com" && row.payload.livemode === false)).toBe(true);
  });

  it("quotes repeatable test rates and validates the parcel", async () => {
    const parcel = { destination_pincode: "560001", weight_grams: 700, length_cm: 20, width_cm: 15, height_cm: 5 };
    const quote = await call("POST", "/rates", parcel);
    expect(quote.body.data).toMatchObject({ mode: "test", base_amount: 70, total_amount: 82.6 });
    expect((await call("POST", "/rates", { ...parcel, length_cm: 2 })).status).toBe(422);
  });

  it("tells an unknown PIN code apart from a directory that is down", async () => {
    expect((await call("GET", "/pincodes/560001")).body.data).toMatchObject({ found: true, city: "Bengaluru" });
    expect((await call("GET", "/pincodes/560009")).body.data).toMatchObject({ found: false, city: null });
    expect((await call("GET", "/pincodes/560002")).status).toBe(503);
    expect((await call("GET", "/pincodes/012345")).status).toBe(422);
  });

  it("runs every console example in order, filling IDs from earlier responses", async () => {
    let ids: ConsoleIds = {};
    for (const preset of CONSOLE_PRESETS) {
      const path = fillPath(preset.path, ids);
      expect(path, preset.id).not.toContain("{");
      const result = await call(preset.method, path, preset.body);
      expect(result.status, `${preset.id}: ${JSON.stringify(result.body)}`).toBeLessThan(300);
      ids = { ...ids, ...idsFromResponse(result.body) };
    }
    expect(ids).toEqual({ orderId: undefined, shipmentId: undefined });
  });

  it("lists logs newest first, by page, for one workspace only", { timeout: 20_000 }, async () => {
    await db.exec("delete from merchant_api_request_logs");
    for (const path of ["/me", "/orders", "/nope"]) await call("GET", path);
    await call("GET", "/me", undefined, orgB);
    // Logs are written after the response, so wait for all four.
    await vi.waitFor(async () => {
      const { rows } = await db.query<{ n: number }>("select count(*)::int as n from merchant_api_request_logs");
      expect(rows[0].n).toBe(4);
    }, { timeout: 10_000 });
    const list = (query: string) => listMerchantApiLogs(holder.client as never, orgA, new URLSearchParams(query));

    const first = await list("limit=2&mode=&result=");
    expect(first.items).toHaveLength(2);
    const second = await list(`limit=2&cursor=${first.next_cursor}`);
    expect(second.next_cursor).toBeNull();
    expect([...first.items, ...second.items].map((row) => row.endpoint).sort()).toEqual(["GET /me", "GET /nope", "GET /orders"]);

    const errors = await list("result=error");
    expect(errors.items).toMatchObject([{ response_status: 404, error_code: "RESOURCE_NOT_FOUND", mode: "test" }]);
    expect((await list("mode=live")).items).toEqual([]);
    const forged = Buffer.from(JSON.stringify({ u: "x),id.gt.(", i: orgB })).toString("base64url");
    await expect(list(`cursor=${forged}`)).rejects.toThrow("Invalid cursor");
  });

  it("closes with the sandbox kill switch and rejects paths outside the API", async () => {
    await expect(call("GET", "//evil")).resolves.toMatchObject({ status: 404 });
    await expect(call("GET", "/../v1/orders")).rejects.toThrow();
    process.env.MERCHANT_API_SANDBOX_ENABLED = "false";
    expect((await call("GET", "/me")).status).toBe(403);
  });
});
