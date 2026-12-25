import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { readWorkbook } from "@/lib/xlsx/read";
import { manifestCsv, manifestFileBase, manifestXlsx } from "@/modules/manifests/export";
import { paginateManifestRows, renderManifestPdf } from "@/modules/manifests/pdf";
import {
  assignToDraft,
  groupForManifests,
  isDraftBookingMismatch,
  isScanned,
  istDate,
  manifestTotals,
  resolveManifestOffice,
  type ManifestDetail,
  type ManifestLine,
} from "@/modules/manifests/service";

const connection = {
  pickup_dropoff_office_id: "22660454",
  pickup_dropoff_office_name: "Kolenchery SO",
  pickup_office_id: "22660001",
  pickup_office_name: "Ernakulam HO",
};

function line(overrides: Partial<ManifestLine> = {}): ManifestLine {
  return {
    shipmentId: crypto.randomUUID(),
    barcode: "EL123456789IN",
    orderNumber: "PB-1001",
    consignee: "Asha Menon",
    city: "Kochi",
    state: "Kerala",
    pincode: "682311",
    company: "Asha Stores",
    line1: "12 MG Road",
    line2: "Near the post office",
    line3: null,
    phone: "9876543210",
    email: "asha@example.com",
    lengthCm: 20,
    widthCm: 15,
    heightCm: 2,
    serviceCode: "SP_INLAND_PARCEL",
    serviceLabel: "Speed Post Parcel",
    weightGrams: 500,
    paymentMode: "PREPAID",
    codAmount: 0,
    tariffAmount: 61,
    shipmentStatus: "MANIFEST_READY",
    addedAt: "2026-10-27T05:00:00Z",
    scanned: null,
    ...overrides,
  };
}

function detail(lines: ManifestLine[], overrides: Partial<ManifestDetail> = {}): ManifestDetail {
  return {
    id: crypto.randomUUID(),
    name: "Manifest 2026-10-27",
    number: "MF-20261027-22660454-01",
    status: "CLOSED",
    date: "2026-10-27",
    officeId: "22660454",
    officeName: "Kolenchery SO",
    shipmentCount: lines.length,
    createdAt: "2026-10-27T05:00:00Z",
    closedAt: "2026-10-27T10:00:00Z",
    reopenedAt: null,
    handedOverAt: null,
    handedOverTo: null,
    handoverNotes: null,
    hasProof: false,
    emailStatus: null,
    emailDeliveryId: null,
    emailRetryable: false,
    lines,
    totals: manifestTotals(lines),
    unscannedCount: 0,
    ...overrides,
  };
}

describe("manifest grouping", () => {
  it("uses the IST calendar day, not UTC", () => {
    expect(istDate(new Date("2026-10-26T18:29:59Z"))).toBe("2026-10-26");
    expect(istDate(new Date("2026-10-26T18:30:00Z"))).toBe("2026-10-27");
  });

  it("prefers the booked office, then the drop-off, then the pickup office", () => {
    expect(resolveManifestOffice("22660001", connection)).toEqual({ id: "22660001", name: "Ernakulam HO" });
    expect(resolveManifestOffice(null, connection)).toEqual({ id: "22660454", name: "Kolenchery SO" });
    expect(resolveManifestOffice(null, { pickup_office_id: "22660001", pickup_office_name: "Ernakulam HO" })).toEqual({
      id: "22660001",
      name: "Ernakulam HO",
    });
    expect(resolveManifestOffice("99999999", connection)).toEqual({ id: "99999999", name: null });
    expect(resolveManifestOffice(null, null)).toEqual({ id: null, name: null });
    expect(
      resolveManifestOffice("22661165", {
        pickup_dropoff_office_id: "22661165",
        pickup_dropoff_office_name: null,
        pickup_office_id: "22661165",
        pickup_office_name: "Kodurmalabar SO",
      })
    ).toEqual({ id: "22661165", name: "Kodurmalabar SO" });
  });

  it("groups shipments per booking office for the day", () => {
    const groups = groupForManifests(
      [
        { id: "a", booking_office_id: "22660454" },
        { id: "b", booking_office_id: null },
        { id: "c", booking_office_id: "22660001" },
      ],
      connection,
      "2026-10-27"
    );
    expect(groups.map((group) => [group.office.id, group.shipmentIds])).toEqual([
      ["22660454", ["a", "b"]],
      ["22660001", ["c"]],
    ]);
  });

  it("splits a shared office across the IST days the shipments were booked", () => {
    const groups = groupForManifests(
      [
        { id: "a", booking_office_id: "22660454", booked_at: "2026-10-26T20:00:00Z" },
        { id: "b", booking_office_id: "22660454", booked_at: "2026-10-25T10:00:00Z" },
        { id: "c", booking_office_id: "22660454" },
      ],
      connection,
      "2026-10-27"
    );
    expect(groups.map((group) => [group.date, group.shipmentIds])).toEqual([
      ["2026-10-27", ["a", "c"]],
      ["2026-10-25", ["b"]],
    ]);
  });
});

describe("assignToDraft", () => {
  function fakeSupabase(
    rpcRows: Array<{ manifest_id: string; shipment_id: string }>,
    shipments: Array<{ id: string; booking_office_id: string; booked_at?: string | null }> = [
      { id: "11111111-1111-4111-8111-111111111111", booking_office_id: "22660454" },
      { id: "22222222-2222-4222-8222-222222222222", booking_office_id: "22660001" },
    ]
  ) {
    const calls: Array<Record<string, unknown>> = [];
    const chain = (data: unknown) => {
      const api: Record<string, unknown> = {};
      for (const name of ["select", "eq", "in"]) api[name] = () => api;
      api.maybeSingle = async () => ({ data, error: null });
      api.then = (resolve: (value: unknown) => void) => resolve({ data, error: null });
      return api;
    };
    return {
      calls,
      client: {
        from(table: string) {
          if (table === "shipments") return chain(shipments);
          return chain(connection);
        },
        async rpc(name: string, args: Record<string, unknown>) {
          calls.push({ name, ...args });
          const ids = args.p_shipment_ids as string[];
          return { data: rpcRows.filter((row) => ids.includes(row.shipment_id)), error: null };
        },
      },
    };
  }

  it("uses today's IST date when booked_at is missing and returns only new links", async () => {
    const fake = fakeSupabase([
      { manifest_id: "m1", shipment_id: "11111111-1111-4111-8111-111111111111" },
    ]);
    const result = await assignToDraft(
      fake.client as never,
      "org",
      ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "not-a-uuid"],
      { now: new Date("2026-10-26T20:00:00Z") }
    );
    expect(fake.calls).toEqual([
      expect.objectContaining({ name: "manifest_add_shipments", p_date: "2026-10-27", p_office_id: "22660454", p_office_name: "Kolenchery SO" }),
      expect.objectContaining({ name: "manifest_add_shipments", p_date: "2026-10-27", p_office_id: "22660001", p_office_name: "Ernakulam HO" }),
    ]);
    // The second shipment was already on a manifest: it is not reported as added.
    expect(result).toEqual({ added: ["11111111-1111-4111-8111-111111111111"], manifestIds: ["m1"] });
  });

  it("calls the RPC with each shipment's IST booking day, not today", async () => {
    const fake = fakeSupabase(
      [
        { manifest_id: "m1", shipment_id: "11111111-1111-4111-8111-111111111111" },
        { manifest_id: "m2", shipment_id: "22222222-2222-4222-8222-222222222222" },
      ],
      [
        {
          id: "11111111-1111-4111-8111-111111111111",
          booking_office_id: "22660454",
          booked_at: "2026-10-26T20:00:00Z",
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          booking_office_id: "22660454",
          booked_at: "2026-10-25T10:00:00Z",
        },
      ]
    );
    await assignToDraft(
      fake.client as never,
      "org",
      ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"],
      { now: new Date("2026-11-01T12:00:00Z") }
    );
    expect(fake.calls).toEqual([
      expect.objectContaining({ name: "manifest_add_shipments", p_date: "2026-10-27", p_office_id: "22660454" }),
      expect.objectContaining({ name: "manifest_add_shipments", p_date: "2026-10-25", p_office_id: "22660454" }),
    ]);
  });
});

describe("draft booking day", () => {
  it("flags an open draft only when the booking day differs", () => {
    expect(isDraftBookingMismatch({ status: "DRAFT", date: "2026-10-27" }, "2026-10-26T10:00:00Z")).toBe(true);
    expect(isDraftBookingMismatch({ status: "DRAFT", date: "2026-10-27" }, "2026-10-26T20:00:00Z")).toBe(false);
    expect(isDraftBookingMismatch({ status: "DRAFT", date: "2026-10-27" }, null)).toBe(false);
    expect(isDraftBookingMismatch({ status: "CLOSED", date: "2026-10-27" }, "2026-10-26T10:00:00Z")).toBe(false);
    expect(isDraftBookingMismatch({ status: "HANDED_OVER", date: "2026-10-27" }, "2026-10-25T10:00:00Z")).toBe(false);
  });
});

describe("manifest totals and scan state", () => {
  it("sums weight, COD and per-service counts", () => {
    const totals = manifestTotals([
      line({ weightGrams: 500 }),
      line({ weightGrams: 1200, paymentMode: "COD", codAmount: 799.5 }),
      line({ weightGrams: 300, serviceCode: "BUSINESS_PARCEL", serviceLabel: "Business Parcel", tariffAmount: null }),
    ]);
    expect(totals).toMatchObject({
      count: 3,
      weightGrams: 2000,
      codCount: 1,
      codAmount: 799.5,
      tariffAmount: 122,
      tariffQuotedCount: 2,
    });
    expect(totals.byService).toEqual([
      { code: "SP_INLAND_PARCEL", label: "Speed Post Parcel", count: 2, weightGrams: 1700 },
      { code: "BUSINESS_PARCEL", label: "Business Parcel", count: 1, weightGrams: 300 },
    ]);
  });

  it("treats an India Post event or movement past pickup as scanned", () => {
    expect(isScanned("MANIFEST_READY", false)).toBe(false);
    expect(isScanned("MANIFEST_READY", true)).toBe(true);
    expect(isScanned("IN_TRANSIT", false)).toBe(true);
    expect(isScanned("DELIVERED", false)).toBe(true);
  });
});

describe("manifest exports", () => {
  const sender = {
    name: "KL TRENDS SP",
    company: "KL TRENDS SP",
    line1: "KLTRENDS TIRURE",
    line2: "CHAMRAVATTOM ROAD PERUNTHALLUR",
    customerId: "1000012345",
    city: "TIRUR",
    state: "KERALA",
    pincode: "676102",
    phone: "8089117541",
  };

  it("writes CSV with BOM, CRLF, quoting and formula neutralising", () => {
    const csv = manifestCsv(detail([line({ consignee: 'Menon, "Asha"', orderNumber: "=HYPERLINK(1)" })]), sender);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const rows = csv.slice(1).split("\r\n");
    expect(rows[0]?.split(",")).toHaveLength(49);
    expect(rows[0]).toContain("DECLARED VALUE");
    expect(rows[0]).toContain("LENGTH ");
    expect(rows[0]).toContain("SENDER ADD LINE 3");
    expect(rows[1]).toContain("EL123456789IN");
    expect(rows[1]).toContain("'=HYPERLINK(1)");
    expect(rows[1]).toContain('"Menon, ""Asha"""');
    expect(rows[1]).toContain("TIRUR - 676102");
  });

  it("round-trips XLSX as a 49-column ArticleDetails sheet", async () => {
    const bytes = await manifestXlsx(detail([line(), line({ barcode: "EL000000002IN", consignee: "ആശ" })]), sender);
    const sheets = await readWorkbook(bytes);
    expect(sheets.map((sheet) => sheet.name)).toEqual(["ArticleDetails"]);
    expect(sheets[0]!.rows[0]).toHaveLength(49);
    expect(sheets[0]!.rows[2]![1]).toBe("EL000000002IN");
    expect(sheets[0]!.rows[2]![7]).toBe("ആശ");
  });

  it("names draft files without a number", () => {
    expect(manifestFileBase({ number: null, date: "2026-10-27", officeId: null })).toBe("MF-DRAFT-20261027-NA");
  });
});

describe("manifest PDF", () => {
  const pdfSender = {
    name: "Lumin Ads",
    company: "Lumin Ads",
    line1: "NH 85",
    line2: "",
    customerId: "1000012345",
    city: "Kolenchery",
    state: "Kerala",
    pincode: "682311",
    phone: "9876543210",
  };

  it("keeps room for the footer on the last page", () => {
    expect(paginateManifestRows(2, 1)).toEqual([2]);
    expect(paginateManifestRows(3, 1)).toEqual([2, 1]);
    expect(paginateManifestRows(10, 1)).toEqual([3, 3, 3, 1]);
    expect(paginateManifestRows(0, 1)).toEqual([0]);
  });

  it("paginates large manifests instead of overflowing one page", async () => {
    const lines = Array.from({ length: 130 }, (_, index) =>
      line({ barcode: `EL${String(index).padStart(9, "0")}IN`, consignee: index % 2 ? "राम कुमार" : "Asha Menon" })
    );
    const bytes = await renderManifestPdf(detail(lines), pdfSender);
    const pdf = await PDFDocument.load(bytes);
    expect(pdf.getPageCount()).toBe(paginateManifestRows(130, 1).length);
    expect(pdf.getTitle()).toContain("MF-20261027-22660454-01");
  });

  it("renders an empty draft", async () => {
    const bytes = await renderManifestPdf(detail([], { status: "DRAFT", number: null }), { ...pdfSender, customerId: null });
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });
});
