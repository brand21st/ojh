import { beforeEach, describe, expect, it, vi } from "vitest";

const service = vi.hoisted(() => ({
  createSalesInvoiceFromOrder: vi.fn(),
  issueSalesInvoice: vi.fn(),
  getSalesInvoiceSettings: vi.fn(),
}));
vi.mock("@/modules/sales-invoices/service", () => service);
vi.mock("@/modules/jobs/service", () => ({ createBackgroundJob: vi.fn() }));

import { runAutoSalesInvoice } from "@/modules/sales-invoices/auto";

type OrderResult = { data: { status: string } | null; error: { message: string } | null };

function client(result: OrderResult) {
  const filters: Record<string, unknown> = {};
  const query = {
    select: () => query,
    eq: (column: string, value: unknown) => {
      filters[column] = value;
      return query;
    },
    maybeSingle: async () => result,
  };
  return { supabase: { from: () => query } as never, filters };
}

describe("runAutoSalesInvoice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    service.createSalesInvoiceFromOrder.mockResolvedValue({ id: "inv-1", status: "DRAFT" });
    service.issueSalesInvoice.mockResolvedValue({ id: "inv-1", status: "ISSUED" });
  });

  it("does not create or number an invoice for a cancelled order", async () => {
    const { supabase, filters } = client({ data: { status: "CANCELLED" }, error: null });
    await expect(runAutoSalesInvoice(supabase, "org-1", "order-1")).resolves.toBeNull();
    expect(service.createSalesInvoiceFromOrder).not.toHaveBeenCalled();
    expect(service.issueSalesInvoice).not.toHaveBeenCalled();
    expect(filters).toEqual({ organization_id: "org-1", id: "order-1" });
  });

  it("issues an invoice for an order that is not cancelled", async () => {
    const { supabase } = client({ data: { status: "READY" }, error: null });
    await expect(runAutoSalesInvoice(supabase, "org-1", "order-1", "user-1")).resolves.toMatchObject({ status: "ISSUED" });
    expect(service.issueSalesInvoice).toHaveBeenCalledWith(supabase, "org-1", "inv-1", "user-1");
  });

  it("fails the job instead of issuing when the order status cannot be read", async () => {
    const { supabase } = client({ data: null, error: { message: "canceling statement due to statement timeout" } });
    await expect(runAutoSalesInvoice(supabase, "org-1", "order-1")).rejects.toThrow("statement timeout");
    expect(service.createSalesInvoiceFromOrder).not.toHaveBeenCalled();
  });

  it("skips an order that no longer exists", async () => {
    const { supabase } = client({ data: null, error: null });
    await expect(runAutoSalesInvoice(supabase, "org-1", "order-1")).resolves.toBeNull();
    expect(service.createSalesInvoiceFromOrder).not.toHaveBeenCalled();
  });
});
