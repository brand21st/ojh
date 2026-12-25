import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://www.postbus.in";
});
const mocks = vi.hoisted(() => ({ listGroupedLabels: vi.fn(), entitlements: vi.fn() }));
vi.mock("@/modules/labels/list", () => ({ listGroupedLabels: mocks.listGroupedLabels }));
vi.mock("@/modules/billing/entitlements", async (original) => ({
  ...(await original<object>()),
  getOrganizationEntitlements: mocks.entitlements,
}));

import { AI_TOOLS } from "@/modules/ai-connect/tools";

const ORG = "40000000-0000-4000-8000-00000000000a";
const FILES = `https://www.postbus.in/dashboard/files/${ORG}`;
const tenant = { organizationId: ORG, permissions: ["orders.read"] } as unknown as TenantContext;
/** Columns a list must never ask for or pass on. */
const secrets = {
  customers: { name: "Asha", phone: "9876543210", email: "asha@example.com" },
  billing_snapshot: { name: "Asha", line1: "12 Beach Road" }, handover_notes: "call 9876543210", error_message: "12 Beach Road",
};
type Answer = { data: unknown; count?: number | null; error: { message: string; code?: string } | null };
let calls: unknown[][];
let answers: Record<string, Answer>;
const db = {
  from(table: string) {
    calls.push(["from", table]);
    const query: Record<string, unknown> = { then: (resolve: (value: unknown) => unknown) => Promise.resolve(answers[table]).then(resolve) };
    // No insert, update or delete: a tool that writes fails here.
    for (const method of ["select", "eq", "in", "gte", "lte", "ilike", "or", "order", "limit", "range"]) {
      query[method] = (...args: unknown[]) => (calls.push([method, ...args]), query);
    }
    return query;
  },
} as unknown as SupabaseClient;

async function run(name: string, args: Record<string, unknown> = {}) {
  const tool = AI_TOOLS.find((item) => item.name === name)!;
  return (await tool.run({ db, tenant, connectionId: "c1" }, tool.input.parse(args))) as Record<string, unknown>;
}

beforeEach(() => {
  calls = [];
  mocks.entitlements.mockReset().mockResolvedValue({ planSlug: "starter", trial: false });
  mocks.listGroupedLabels.mockReset().mockResolvedValue({
    total: 21,
    items: [
      { indiaPostLabelId: "l1", barcodeStatus: "READY", barcode: "CK123456789IN", trackingNumber: "CK123456789IN", orderNumber: "SHOP-1", createdAt: "2026-12-24T19:00:00Z", ...secrets },
      { indiaPostLabelId: "l2", barcodeStatus: "PENDING", barcode: "CK123456788IN", trackingNumber: "CK123456788IN", orderNumber: "SHOP-2", createdAt: "2026-12-24T19:00:00Z" },
    ],
  });
  answers = {
    manifests: {
      data: [{ id: "m1", manifest_number: "MAN-1", manifest_date: "2026-12-24", office_name: "Kochi HO", shipment_count: 3, status: "CLOSED", ...secrets }],
      count: 41, error: null,
    },
    sales_invoices: {
      data: [
        { id: "i1", invoice_number: "INV-1", invoice_date: "2026-12-24", status: "ISSUED", document_kind: "SALES", payment_status: "PAID", grand_total_paise: "50050", orders: { order_number: "SHOP-1", ...secrets }, ...secrets },
        { id: "i2", invoice_number: null, invoice_date: null, status: "DRAFT", document_kind: "SALES", payment_status: "UNPAID", grand_total_paise: 100, orders: [{ order_number: "SHOP-2" }] },
      ],
      count: 2, error: null,
    },
    shipping_invoices: {
      data: [
        { id: "s1", invoice_number: "PB-1", invoice_date: "2026-12-24", status: "GENERATED", total_amount: "80.50", orders: { order_number: "SHOP-1" }, ...secrets },
        { id: "s2", invoice_number: "PB-2", invoice_date: "2026-12-24", status: "FAILED", total_amount: "80.50", orders: null },
      ],
      count: 2, error: null,
    },
    orders: { data: [{ id: "o1" }], error: null },
  };
});

const EVERY: [string, Record<string, unknown>][] = [
  ["list_labels", {}], ["list_manifests", {}], ["list_invoices", { kind: "sales" }], ["list_invoices", { kind: "shipping", search: "SHOP-1" }],
];

it("returns and requests no customer data", async () => {
  for (const [name, args] of EVERY) {
    const text = JSON.stringify(await run(name, args));
    for (const secret of ["Asha", "9876543210", "asha@example.com", "Beach Road"]) expect(text).not.toContain(secret);
  }
  const columns = calls.filter(([method]) => method === "select").map(([, value]) => String(value)).join();
  expect(columns).not.toMatch(/\*|customer|snapshot|notes|error_message/);
});

it("reads one workspace only", async () => {
  for (const [name, args] of EVERY) await run(name, args);
  const reads = calls.filter(([method]) => method === "from").length;
  expect(calls.filter(([method, column, value]) => method === "eq" && column === "organization_id" && value === ORG)).toHaveLength(reads);
  expect(mocks.listGroupedLabels.mock.calls[0][1].organizationId).toBe(ORG);
});

it("lists labels with a link only when the file is ready", async () => {
  const answer = await run("list_labels", { from: "2026-12-20", order_number: "#SHOP-1" });
  expect(answer).toMatchObject({ page: 1, total: 21, has_more: true });
  expect(answer.labels).toEqual([
    { order_number: "SHOP-1", tracking_number: "CK123456789IN", created_at: "2026-12-25T00:30:00+05:30", ready: true, label: `${FILES}/shipping-label/l1`, india_post_label: `${FILES}/india-post-label/l1` },
    { order_number: "SHOP-2", tracking_number: "CK123456788IN", created_at: "2026-12-25T00:30:00+05:30", ready: false, label: null, india_post_label: null },
  ]);
  expect(mocks.listGroupedLabels.mock.calls[0][2]).toMatchObject({ page: 1, pageSize: 20, q: "SHOP-1", date: "range", from: "2026-12-20", timezone: "Asia/Kolkata" });
});

it("offers the India Post label only on the plan that has it", async () => {
  mocks.entitlements.mockResolvedValue({ planSlug: "pro", trial: false });
  const [first] = (await run("list_labels")).labels as Record<string, unknown>[];
  expect(first).not.toHaveProperty("india_post_label");
  expect(first.label).toBe(`${FILES}/shipping-label/l1`);
});

it("lists manifests with their four files", async () => {
  const answer = await run("list_manifests", { from: "2026-12-01", to: "2026-12-31", status: "CLOSED", page: 2 });
  expect(answer).toMatchObject({ page: 2, total: 41, has_more: true });
  expect(answer.manifests).toEqual([{
    number: "MAN-1", date: "2026-12-24", office: "Kochi HO", parcels: 3, status: "CLOSED",
    excel: `${FILES}/manifest-excel/m1`, india_post_excel: `${FILES}/manifest-india-post-excel/m1`, pdf: `${FILES}/manifest-pdf/m1`, csv: `${FILES}/manifest-csv/m1`,
  }]);
  expect(calls).toEqual(expect.arrayContaining([
    ["eq", "status", "CLOSED"], ["gte", "manifest_date", "2026-12-01"], ["lte", "manifest_date", "2026-12-31"], ["range", 20, 39],
  ]));
});

it("lists both kinds of invoice in rupees", async () => {
  expect((await run("list_invoices", { kind: "sales" })).invoices).toEqual([
    { number: "INV-1", type: "SALES", date: "2026-12-24", order_number: "SHOP-1", amount: 500.5, status: "ISSUED", payment_status: "PAID", ready: true, pdf: `${FILES}/sales-invoice/i1` },
    { number: null, type: "SALES", date: null, order_number: "SHOP-2", amount: 1, status: "DRAFT", payment_status: "UNPAID", ready: false, pdf: null },
  ]);
  expect((await run("list_invoices", { kind: "shipping" })).invoices).toEqual([
    { number: "PB-1", date: "2026-12-24", order_number: "SHOP-1", amount: 80.5, status: "GENERATED", ready: true, pdf: `${FILES}/shipping-invoice/s1` },
    { number: "PB-2", date: "2026-12-24", order_number: null, amount: 80.5, status: "FAILED", ready: false, pdf: null },
  ]);
});

it("searches invoice and order numbers, never customers", async () => {
  await run("list_invoices", { kind: "sales", search: "#SHOP-1" });
  expect(calls).toContainEqual(["ilike", "order_number", "%SHOP-1%"]);
  expect(calls).toContainEqual(["or", "invoice_number.ilike.%SHOP-1%,order_id.in.(o1)"]);
});

it("finds invoice numbers written with an underscore", async () => {
  await run("list_invoices", { kind: "shipping", search: "INV_25" });
  expect(calls).toContainEqual(["or", "invoice_number.ilike.%INV_25%,order_id.in.(o1)"]);
  await run("list_invoices", { kind: "shipping", search: 'A",(x)%*\\\\B' });
  expect(String(calls.filter(([method]) => method === "or").at(-1)![1])).toBe("invoice_number.ilike.%A x B%,order_id.in.(o1)");
});

it("refuses a search that would match everything", async () => {
  for (const term of ["%", "*", " , ", "#", "\\", "_"]) {
    expect(await run("list_invoices", { kind: "sales", search: term })).toHaveProperty("error");
    expect(await run("list_labels", { order_number: term })).toHaveProperty("error");
  }
  expect(mocks.listGroupedLabels).not.toHaveBeenCalled();
});

it("answers wrong dates, a missing page and a database fault differently", async () => {
  for (const [name, args] of EVERY) expect(await run(name, { ...args, from: "2026-12-02", to: "2026-12-01" })).toHaveProperty("error");
  // Without an end date the end is today, so a later start must not be swapped with it.
  expect(await run("list_labels", { from: "2999-01-01" })).toHaveProperty("error");
  answers.manifests = { data: null, count: null, error: { code: "PGRST103", message: "range" } };
  expect(await run("list_manifests", { page: 99 })).toEqual({ error: "There is no such page." });
  answers.manifests = { data: null, count: null, error: { message: "timeout" } };
  await expect(run("list_manifests")).rejects.toThrow("timeout");
});
