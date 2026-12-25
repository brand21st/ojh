import type { SupabaseClient } from "@supabase/supabase-js";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { beforeEach, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { parseCsv } from "@/lib/csv";

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://www.postbus.in";
});
const mocks = vi.hoisted(() => ({ planRefusal: vi.fn() }));
vi.mock("@/modules/sidekick/gates", async (original) => ({ ...(await original<object>()), routePlanRefusal: mocks.planRefusal }));

import { linkedFile } from "@/modules/ai-connect/file-links";
import { loadReport } from "@/modules/ai-connect/reports/data";
import { reportFile } from "@/modules/ai-connect/reports/files";
import { parseReport, reportSlug, type ReportRequest } from "@/modules/ai-connect/reports/spec";
import { AI_TOOLS } from "@/modules/ai-connect/tools";

const ORG = "40000000-0000-4000-8000-00000000000a";
const DAYS = { from: "2026-12-01", to: "2026-12-25" };
const tenant = { organizationId: ORG, permissions: ["orders.read", "shipments.read"] } as unknown as TenantContext;
const person = { name: "Asha =1+1", phone: "9876543210", email: "asha@example.com" };
const place = { name: "Asha", line1: "12 Beach Road", phone: "9876543210", city: "Kochi", state: "Kerala", pincode: "682001" };

let tables: Record<string, Record<string, unknown>[]>;
let calls: unknown[][];
/** Answers at most 1,000 rows a time, like the live database. */
const db = {
  from(table: string) {
    calls.push(["from", table]);
    let head = false;
    let span: [number, number] = [0, 999];
    const query: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve({
          data: head ? null : tables[table].slice(span[0], Math.min(span[1] + 1, span[0] + 1000)),
          count: tables[table].length,
          error: null,
        }).then(resolve),
    };
    for (const method of ["select", "eq", "in", "gte", "lte", "not", "order", "range"]) {
      query[method] = (...args: unknown[]) => {
        calls.push([method, ...args]);
        if (method === "select") head = Boolean((args[1] as { head?: boolean } | undefined)?.head);
        if (method === "range") span = args as [number, number];
        return query;
      };
    }
    return query;
  },
  rpc: async (name: string, args: Record<string, unknown>) => {
    calls.push(["rpc", name, args]);
    return {
      data: [
        { day: "2026-12-02", source: "SHOPIFY", cod: true, orders: 2, amount: 100.1 },
        { day: "2026-12-02", source: "SHOPIFY", cod: false, orders: 1, amount: 50.2 },
        { day: "2026-12-03", source: "MANUAL", cod: false, orders: 1, amount: 10 },
      ],
      error: null,
    };
  },
} as unknown as SupabaseClient;

const order = (n: number) => ({
  id: `o${n}`, order_number: `SHOP-${n}`, source: "SHOPIFY", status: "IN_TRANSIT", payment_status: "COD", total_amount: "499.50",
  created_at: "2026-12-24T19:00:00Z", customers: person, shipping_address: place,
});
const request = (extra: Partial<ReportRequest> = {}): ReportRequest => ({ report: "orders", ...DAYS, status: null, format: "csv", ...extra });
const exportTool = AI_TOOLS.find((tool) => tool.name === "export_report")!;
const run = (args: Record<string, unknown>, member = tenant) =>
  exportTool.run({ db, tenant: member, connectionId: "c1" }, exportTool.input.parse(args)) as Promise<Record<string, unknown>>;

beforeEach(() => {
  calls = [];
  mocks.planRefusal.mockReset().mockResolvedValue(null);
  tables = {
    orders: [order(1), order(2)],
    shipments: [{
      id: "s1", tracking_number: "CK123456789IN", barcode: "CK123456789IN", booked_at: "2026-12-24T19:00:00Z", status: "FAILED", operational_status: null,
      orders: { order_number: "SHOP-1" }, customers: person, shipping_address: place,
    }],
    sales_invoices: [{ id: "i1", invoice_number: "INV-1", document_kind: "SALES", invoice_date: "2026-12-24", grand_total_paise: "50050", status: "ISSUED", payment_status: "PAID", orders: { order_number: "SHOP-1" } }],
    shipping_invoices: [{ id: "p1", invoice_number: "PB-1", invoice_date: "2026-12-24", total_amount: "80.50", status: "GENERATED", orders: { order_number: "SHOP-1" } }],
  };
});

it("reads back exactly the links it writes, and nothing else", () => {
  for (const wanted of [request(), request({ status: "IN_TRANSIT", format: "pdf" }), request({ report: "sales-invoices", format: "xlsx" })]) {
    expect(parseReport(reportSlug(wanted))).toEqual(wanted);
  }
  for (const wrong of [
    "", "orders", "orders_2026-12-01_2026-12-25_all_exe", "users_2026-12-01_2026-12-25_all_csv", "constructor_2026-12-01_2026-12-25_all_csv",
    "orders_2026-12-25_2026-12-01_all_csv", "orders_2026-02-30_2026-12-01_all_csv", "orders_2026-12-01_2026-12-25_nope_csv",
    "revenue_2026-12-01_2026-12-25_booked_csv", "revenue_2024-12-01_2026-12-25_all_csv", "orders_2026-12-01_2026-12-25_all_csv_x",
  ]) expect(parseReport(wrong), wrong).toBeNull();
});

it("opens a report from its link through the download for that workspace", () => {
  const slug = reportSlug(request({ format: "pdf" }));
  expect(linkedFile(ORG, "report", slug)).toEqual({ label: "Orders, 2026-12-01 to 2026-12-25", download: `/api/v1/ai-reports/${slug}` });
  expect(linkedFile(ORG, "report", "50000000-0000-4000-8000-000000000001")).toBeNull();
  expect(linkedFile(ORG, "sales-invoice", slug)).toBeNull();
});

it("writes orders in Indian time without phone, email or address", async () => {
  const { bytes, name, type } = await reportFile(request(), await loadReport(db, tenant.organizationId, request()));
  const text = new TextDecoder().decode(bytes);
  expect(parseCsv(text)).toEqual([
    ["Order number", "Date", "Store", "Status", "Payment", "Amount (Rs)", "Customer", "City", "State", "PIN code"],
    ["SHOP-1", "2026-12-25 00:30", "Shopify", "In transit", "COD", "499.5", "Asha =1+1", "Kochi", "Kerala", "682001"],
    ["SHOP-2", "2026-12-25 00:30", "Shopify", "In transit", "COD", "499.5", "Asha =1+1", "Kochi", "Kerala", "682001"],
  ]);
  expect(name).toBe("orders-2026-12-01-to-2026-12-25.csv");
  expect(type).toContain("text/csv");
  for (const secret of ["9876543210", "asha@example.com", "Beach Road"]) expect(text).not.toContain(secret);
  expect(calls.filter(([method]) => method === "select").join()).not.toMatch(/\*|phone|email|line1/);
  expect(calls).toEqual(expect.arrayContaining([
    ["eq", "organization_id", ORG], ["gte", "created_at", "2026-11-30T18:30:00.000Z"], ["lte", "created_at", "2026-12-25T18:29:59.999Z"],
  ]));
});

it("lists booked parcels by booking date, with a booked parcel never shown as failed", async () => {
  const wanted = request({ report: "parcels", status: "BOOKED" });
  const table = await loadReport(db, ORG, wanted);
  expect(table.rows).toEqual([["CK123456789IN", "SHOP-1", "2026-12-25 00:30", "Booked", "Asha =1+1", "Kochi", "Kerala", "682001"]]);
  expect(calls).toContainEqual(["gte", "booked_at", "2026-11-30T18:30:00.000Z"]);
  const statuses = calls.find(([method, column]) => method === "in" && column === "status")![2] as string[];
  expect(statuses).toEqual(expect.arrayContaining(["BOOKED", "LABEL_READY", "FAILED"]));
  expect(statuses).not.toContain("DELIVERED");
});

it("adds revenue per day and store, and both kinds of invoice", async () => {
  expect((await loadReport(db, ORG, request({ report: "revenue" }))).rows).toEqual([
    ["2026-12-02", "Shopify", 3, 100.1, 50.2, 150.3],
    ["2026-12-03", "Manual", 1, 0, 10, 10],
  ]);
  expect((await loadReport(db, ORG, request({ report: "sales-invoices" }))).rows).toEqual([["INV-1", "Sales", "2026-12-24", "SHOP-1", 500.5, "Issued", "Paid"]]);
  expect((await loadReport(db, ORG, request({ report: "shipping-invoices" }))).rows).toEqual([["PB-1", "2026-12-24", "SHOP-1", 80.5, "Generated"]]);
});

it("reads past the 1,000 rows one answer can hold, and refuses rather than cuts", async () => {
  tables.orders = Array.from({ length: 2500 }, (_, i) => order(i));
  const table = await loadReport(db, ORG, request());
  expect(new Set(table.rows.map((row) => row[0])).size).toBe(2500);
  await expect(loadReport(db, ORG, request({ format: "pdf" }))).rejects.toThrow("1,000");
  expect(await run({ report: "orders", format: "pdf", ...DAYS })).toEqual({ error: expect.stringContaining("2,500") });
  tables.orders = Array.from({ length: 10_001 }, (_, i) => order(i));
  await expect(loadReport(db, ORG, request())).rejects.toThrow("10,000");
});

it("makes an Excel file with numbers and a PDF that holds every row", async () => {
  tables.orders = Array.from({ length: 120 }, (_, i) => ({ ...order(i), customers: { name: i % 2 ? "ആശ മേനോൻ 😀" : "A".repeat(90) } }));
  const excel = await reportFile(request({ format: "xlsx" }), await loadReport(db, ORG, request({ format: "xlsx" })));
  const sheet = await (await JSZip.loadAsync(excel.bytes)).file("xl/worksheets/sheet1.xml")!.async("string");
  expect(sheet).toContain("<v>499.5</v>");
  expect(sheet.match(/<row /g)).toHaveLength(121);
  const pdf = await reportFile(request({ format: "pdf" }), await loadReport(db, ORG, request({ format: "pdf" })));
  expect(pdf.type).toBe("application/pdf");
  expect((await PDFDocument.load(pdf.bytes)).getPageCount()).toBeGreaterThan(2);
}, 30_000);

it("gives the AI app a count and a link only", async () => {
  const answer = await run({ report: "orders", format: "xlsx", ...DAYS, status: "IN_TRANSIT" });
  expect(answer).toEqual({
    report: "Orders", ...DAYS, rows: 2, format: "xlsx",
    download: `https://www.postbus.in/dashboard/files/${ORG}/report/orders_2026-12-01_2026-12-25_in-transit_xlsx`,
  });
  expect(calls).toContainEqual(["eq", "status", "IN_TRANSIT"]);
});

it("explains what cannot be exported", async () => {
  const wrong = { report: "orders", format: "csv", ...DAYS };
  expect(await run({ ...wrong, from: "2026-12-26" })).toHaveProperty("error");
  expect(await run({ ...wrong, status: "NDR" })).toEqual({ error: expect.stringContaining("IN_TRANSIT") });
  expect(await run({ ...wrong, report: "revenue", from: "2025-01-01" })).toEqual({ error: expect.stringContaining("366") });
  tables.orders = [];
  expect(await run(wrong)).toEqual({ error: expect.stringContaining("no orders") });
});

it("checks the permission and plan of the report asked for", async () => {
  const packer = { ...tenant, permissions: ["orders.read"] } as TenantContext;
  expect(await run({ report: "parcels", format: "csv", ...DAYS }, packer)).toHaveProperty("error");
  mocks.planRefusal.mockResolvedValue("Upgrade to use this.");
  expect(await run({ report: "revenue", format: "csv", ...DAYS })).toEqual({ error: "Upgrade to use this." });
  expect(mocks.planRefusal).toHaveBeenLastCalledWith(db, tenant, "GET", "dashboard/analytics");
  expect(calls).toEqual([]);
});
