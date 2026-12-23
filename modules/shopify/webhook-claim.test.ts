import { beforeEach, describe, expect, it, vi } from "vitest";
import { insertOnceUpsert } from "@/lib/supabase/insert-once.testkit";
import { createHmac } from "node:crypto";

const importOrder = vi.fn();
vi.mock("@/modules/shopify/orders", () => ({
  importShopifyWebhookOrder: (...args: unknown[]) => importOrder(...args),
  importShopifyProgressReported: vi.fn(),
}));

type KeyRow = { organization_id: string; key: string; processing_state: string; created_at: string };
const keys = new Map<string, KeyRow>();
let insertError: { code: string; message: string } | null = null;
let deleteFails = false;
let lookupFails = false;

/** Only the idempotency_keys calls the claim makes, with the table's unique key and filters. */
function keyTable() {
  let op: "select" | "insert" | "update" | "delete" = "select";
  let payload: Partial<KeyRow> = {};
  const filters: Array<[keyof KeyRow, unknown]> = [];
  const run = () => {
    if (op === "insert") {
      if (insertError) return { data: null, error: insertError };
      const row = { processing_state: "completed", created_at: new Date().toISOString(), ...payload } as KeyRow;
      if (keys.has(row.key)) return { data: null, error: { code: "23505", message: "duplicate key" } };
      keys.set(row.key, row);
      return { data: null, error: null };
    }
    const row = [...keys.values()].find((item) => filters.every(([column, value]) => item[column] === value));
    if (op === "delete") {
      if (deleteFails) return { data: null, error: { code: "57014", message: "statement timeout" } };
      if (row) keys.delete(row.key);
    }
    if (op === "update" && row) Object.assign(row, payload);
    return { data: row ? { ...row } : null, error: null };
  };
  const query: Record<string, unknown> = {
    select: () => query,
    insert: (value: Partial<KeyRow>) => ((op = "insert"), (payload = value), query),
    update: (value: Partial<KeyRow>) => ((op = "update"), (payload = value), query),
    delete: () => ((op = "delete"), query),
    eq: (column: keyof KeyRow, value: unknown) => (filters.push([column, value]), query),
    maybeSingle: async () => run(),
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
  };
  query.upsert = insertOnceUpsert(query);
  return query;
}

const connection = { id: "conn-1", organization_id: "org-1", shop_domain: "demo.myshopify.com", status: "CONNECTED" };
const admin = {
  from(table: string) {
    if (table === "idempotency_keys") return keyTable();
    const query: Record<string, unknown> = {};
    for (const name of ["select", "update", "eq"]) query[name] = () => query;
    query.ilike = async () =>
      lookupFails ? { data: null, error: { message: "statement timeout" } } : { data: [connection], error: null };
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve);
    return query;
  },
};
vi.mock("@/lib/supabase/admin", () => ({ hasAdminClient: () => true, createAdminClient: () => admin }));
vi.mock("@/modules/shopify/oauth", async (original) => ({
  ...(await original<typeof import("@/modules/shopify/oauth")>()),
  resolveShopifyWebhookSecrets: () => ["test-secret"],
}));

import { handleInboundWebhook } from "@/lib/api/v1/inbound-webhooks";

function deliver() {
  const body = JSON.stringify({ id: 1001, name: "#1001" });
  return handleInboundWebhook(
    new Request("http://localhost/api/v1/webhooks/shopify", {
      method: "POST",
      body,
      headers: {
        "x-shopify-topic": "orders/create",
        "x-shopify-shop-domain": "demo.myshopify.com",
        "x-shopify-webhook-id": "wh-1",
        "x-shopify-hmac-sha256": createHmac("sha256", "test-secret").update(body).digest("base64"),
      },
    }) as never,
    "webhooks/shopify"
  );
}

describe("Shopify order webhook redelivery", () => {
  beforeEach(() => {
    keys.clear();
    insertError = null;
    deleteFails = false;
    lookupFails = false;
    importOrder.mockReset();
    importOrder.mockResolvedValue({ imported: true });
  });

  it("imports the order on Shopify's retry after the first import failed", async () => {
    importOrder.mockRejectedValueOnce(new Error("canceling statement due to statement timeout"));
    await expect(deliver()).rejects.toThrow("statement timeout");
    await expect(deliver()).resolves.toEqual({ accepted: true });
    expect(importOrder).toHaveBeenCalledTimes(2);
  });

  it("ignores a redelivery once the order was imported", async () => {
    await deliver();
    await expect(deliver()).resolves.toEqual({ duplicate: true });
    expect(importOrder).toHaveBeenCalledTimes(1);
  });

  it("asks Shopify to retry later while the first delivery is still importing", async () => {
    let finish: (value: unknown) => void = () => undefined;
    importOrder.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const first = deliver();
    await vi.waitFor(() => expect(importOrder).toHaveBeenCalledTimes(1));
    await expect(deliver()).rejects.toMatchObject({ status: 409 });
    finish({ imported: true });
    await expect(first).resolves.toEqual({ accepted: true });
    expect(importOrder).toHaveBeenCalledTimes(1);
  });

  it("takes over a delivery that died without finishing", async () => {
    importOrder.mockRejectedValueOnce(new Error("statement timeout"));
    deleteFails = true;
    await expect(deliver()).rejects.toThrow("statement timeout");
    await expect(deliver()).rejects.toMatchObject({ status: 409 });
    for (const row of keys.values()) row.created_at = new Date(Date.now() - 11 * 60_000).toISOString();
    await expect(deliver()).resolves.toEqual({ accepted: true });
  });

  it("does not accept a delivery it could not record", async () => {
    insertError = { code: "57014", message: "canceling statement due to statement timeout" };
    await expect(deliver()).rejects.toThrow();
    expect(importOrder).not.toHaveBeenCalled();
  });

  it("does not accept a delivery when the store lookup fails", async () => {
    lookupFails = true;
    await expect(deliver()).rejects.toThrow("statement timeout");
  });

  it("treats keys stored before this change as finished", async () => {
    await deliver();
    for (const row of keys.values()) row.processing_state = "completed";
    await expect(deliver()).resolves.toEqual({ duplicate: true });
  });
});
