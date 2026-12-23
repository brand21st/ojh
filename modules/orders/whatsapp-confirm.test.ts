import { describe, expect, it } from "vitest";
import type { TenantContext } from "@/lib/api/context";
import { confirmWhatsAppOrder } from "@/modules/orders/service";

const ctx: TenantContext = {
  userId: "user-1",
  email: "ops@example.com",
  fullName: "Ops",
  organizationId: "org-1",
  organizationName: "PostBus",
  role: "MANAGER",
  permissions: ["orders.write"],
};

const catalogLine = {
  id: "line-1",
  product_id: "11111111-1111-4111-8111-111111111111",
  title: "Premium T-Shirt",
  sku: "TSHIRT-001",
  quantity: 1,
  unit_price: 999,
  weight_grams: 250,
  image_url: "cover.jpg",
};

function mockClient(options?: {
  alreadyConfirmed?: boolean;
  shippingAmount?: number | string | null;
  lines?: Array<Record<string, unknown>>;
  linesError?: { message: string };
}) {
  const updates: Record<string, unknown>[] = [];
  let deletedLines = false;
  const order = {
    id: "order-1",
    source: "WHATSAPP",
    status: "IMPORTED",
    payment_status: "PENDING",
    customer_id: "cust-1",
    shipping_address_id: "addr-1",
    metadata: {},
    total_amount: 999,
    ...(options && "shippingAmount" in options ? { shipping_amount: options.shippingAmount } : {}),
  };
  return {
    updates,
    deletedLines: () => deletedLines,
    from: (table: string) => {
      const query: Record<string, unknown> = {};
      const self = () => query;
      query.select = self;
      query.eq = self;
      query.insert = self;
      query.delete = () => {
        deletedLines = true;
        return query;
      };
      query.update = (row: unknown) => {
        updates.push(row as Record<string, unknown>);
        return query;
      };
      query.maybeSingle = async () => {
        if (table === "orders" && updates.length) {
          return { data: options?.alreadyConfirmed ? null : { ...order, ...updates[0] }, error: null };
        }
        if (table === "orders") return { data: order, error: null };
        return { data: null, error: null };
      };
      query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
        if (table === "order_line_items") {
          return Promise.resolve({ data: options?.linesError ? null : (options?.lines ?? [catalogLine]), error: options?.linesError ?? null }).then(resolve, reject);
        }
        return Promise.resolve({ data: null, error: null }).then(resolve, reject);
      };
      return query;
    },
  };
}

describe("confirmWhatsAppOrder catalog snapshot", () => {
  it("records the amount actually received without replacing catalog lines", async () => {
    const client = mockClient();
    await confirmWhatsAppOrder(client as never, ctx, "order-1", {
      paymentType: "COD",
      amount: 200,
      lineItems: [{ title: "hack", quantity: 1, unitPrice: 1 }],
    });
    expect(client.updates[0]).toMatchObject({
      payment_status: "PARTIAL",
      amount_paid: 200,
      cod_amount: 799,
      total_amount: 999,
      status: "READY",
    });
    expect(client.deletedLines()).toBe(false);
  });

  it("treats a zero received amount as full COD collect", async () => {
    const client = mockClient();
    await confirmWhatsAppOrder(client as never, ctx, "order-1", {
      paymentType: "COD",
      amount: 0,
    });
    expect(client.updates[0]).toMatchObject({
      payment_status: "COD",
      amount_paid: 0,
      cod_amount: 999,
    });
  });

  it("records a short prepaid receipt as partial instead of marking the order paid", async () => {
    const client = mockClient();
    await confirmWhatsAppOrder(client as never, ctx, "order-1", {
      paymentType: "PREPAID",
      amount: 299.7,
    });
    expect(client.updates[0]).toMatchObject({
      payment_status: "PARTIAL",
      amount_paid: 299.7,
      cod_amount: 699.3,
    });
  });
});

describe("confirmWhatsAppOrder delivery charge", () => {
  const line = { ...catalogLine, unit_price: 1000 };

  async function confirm(
    amount: number,
    options: Parameters<typeof mockClient>[0] = {},
    input: Partial<Parameters<typeof confirmWhatsAppOrder>[3]> = {}
  ) {
    const client = mockClient({ shippingAmount: 60, lines: [line], ...options });
    await confirmWhatsAppOrder(client as never, ctx, "order-1", { paymentType: "COD", amount, ...input });
    return { update: client.updates[0], deletedLines: client.deletedLines() };
  }

  it.each([
    [0, "COD", 0, 1060],
    [200, "PARTIAL", 200, 860],
    [1000, "PARTIAL", 1000, 60],
    [1060, "PAID", 1060, 0],
  ])("keeps delivery when %d was received", async (amount, status, paid, cod) => {
    const { update } = await confirm(amount);
    expect(update).toMatchObject({
      subtotal: 1000,
      shipping_amount: 60,
      total_amount: 1060,
      payment_status: status,
      amount_paid: paid,
      cod_amount: cod,
    });
  });

  it("does not mark a prepaid order paid when only the goods were paid for", async () => {
    const { update } = await confirm(1000, {}, { paymentType: "PREPAID" });
    expect(update).toMatchObject({ payment_status: "PARTIAL", amount_paid: 1000, cod_amount: 60 });
  });

  it("reads the charge as the database returns it", async () => {
    const { update } = await confirm(0, { shippingAmount: "60.50" });
    expect(update).toMatchObject({ total_amount: 1060.5, cod_amount: 1060.5 });
  });

  it.each([[0], [null], [undefined]])("adds nothing when the saved charge is %s", async (shippingAmount) => {
    const { update } = await confirm(0, { shippingAmount });
    expect(update).toMatchObject({ subtotal: 1000, shipping_amount: 0, total_amount: 1000, cod_amount: 1000 });
  });

  it("keeps the saved lines when a product was deleted after the order", async () => {
    const lines = [line, { ...line, id: "line-2", product_id: null, unit_price: 500 }];
    const some = await confirm(0, { lines }, { lineItems: [{ title: "WhatsApp order", quantity: 1, unitPrice: 0 }] });
    expect(some.update).toMatchObject({ subtotal: 1500, total_amount: 1560, cod_amount: 1560 });
    const all = await confirm(0, { lines: [lines[1]] }, { lineItems: [{ title: "WhatsApp order", quantity: 1, unitPrice: 0 }] });
    expect(all.update).toMatchObject({ subtotal: 500, total_amount: 560, cod_amount: 560 });
    expect(all.deletedLines).toBe(false);
  });

  it("uses the merchant's amount as the whole total for an order without catalogue lines", async () => {
    const placeholder = { ...line, product_id: null, unit_price: 0 };
    const { update, deletedLines } = await confirm(750, { shippingAmount: 0, lines: [placeholder] }, {
      lineItems: [{ title: "Saree", quantity: 1, unitPrice: 750 }],
    });
    expect(update).toMatchObject({ subtotal: 750, shipping_amount: 0, total_amount: 750, payment_status: "PAID", amount_paid: 750 });
    expect(deletedLines).toBe(true);
  });

  it("does not count delivery twice when an order has no saved lines", async () => {
    const { update } = await confirm(1060, { lines: [] });
    expect(update).toMatchObject({ subtotal: 1060, shipping_amount: 0, total_amount: 1060, payment_status: "PAID" });
  });

  it("changes nothing when the saved lines cannot be read", async () => {
    const client = mockClient({ shippingAmount: 60, linesError: { message: "connection lost" } });
    await expect(
      confirmWhatsAppOrder(client as never, ctx, "order-1", { paymentType: "COD", amount: 0 })
    ).rejects.toThrow("connection lost");
    expect(client.updates).toEqual([]);
    expect(client.deletedLines()).toBe(false);
  });
});
