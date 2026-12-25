import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/lib/api/errors";
import type { TenantContext } from "@/lib/api/context";
import { hashSecret } from "@/lib/security/crypto";
import {
  getPublicCustomerOrderLink,
  lookupPublicOrderLinkPincode,
  submitPublicCustomerOrderLink,
} from "@/modules/customer-order-links/public";
import {
  confirmCustomerOrderLinkSchema,
  customerOrderLinkPath,
  parseCustomerOrderLinkParts,
  submitCustomerOrderLinkSchema,
} from "@/modules/customer-order-links/schema";
import { hashedCustomerOrderPublicId } from "@/modules/customer-order-links/public-id";
import {
  confirmLegacyCustomerOrderLink,
  getMerchantCollectionLink,
  listWhatsAppPendingOrders,
} from "@/modules/customer-order-links/service";
import { confirmWhatsAppOrder, createManualOrder } from "@/modules/orders/service";
import { indiaPostFromRow } from "@/modules/india-post/provider";
import { assertOnlinePaymentAvailable, createStorefrontPayment } from "@/modules/merchant-payments/checkout";
import { loadCatalogProducts } from "@/modules/products/service";
import { notifyStorefrontOrderCreated } from "@/modules/storefront/order-notify";
import { quotePublicStorePayment } from "@/modules/storefront/quote";

vi.mock("@/modules/storefront/order-notify", () => ({
  notifyStorefrontOrderCreated: vi.fn(async () => {}),
}));

vi.mock("@/modules/merchant-payments/checkout", async (original) => {
  const actual = await original<typeof import("@/modules/merchant-payments/checkout")>();
  return {
    ...actual,
    assertOnlinePaymentAvailable: vi.fn(actual.assertOnlinePaymentAvailable),
    createStorefrontPayment: vi.fn(actual.createStorefrontPayment),
  };
});

vi.mock("@/modules/orders/service", () => ({
  createManualOrder: vi.fn(async () => ({ id: "order-1", order_number: "WA-PB-10001", totalAmount: 1499 })),
  confirmWhatsAppOrder: vi.fn(async () => ({ id: "order-1", status: "READY" })),
}));

vi.mock("@/modules/india-post/provider", () => ({
  indiaPostFromRow: vi.fn(),
}));

vi.mock("@/modules/products/service", () => ({
  loadCatalogProducts: vi.fn(async () => []),
}));

const ctx: TenantContext = {
  userId: "user-1",
  email: "ops@example.com",
  fullName: "Ops",
  organizationId: "org-1",
  organizationName: "PostBus",
  role: "OPERATOR",
  permissions: ["orders.write"],
};

const TOKEN = "a".repeat(64);
const HASH = hashSecret(TOKEN);
const TOKEN_REF = { kind: "token" as const, token: TOKEN };
const PATH_REF = { kind: "path" as const, workspace: "merchant-a" };

type Row = Record<string, unknown>;

function thenable(result: { data: unknown; error: unknown; count?: number | null }) {
  const query: Record<string, unknown> = {
    insert: () => query,
    update: () => query,
    select: () => query,
    eq: () => query,
    in: () => query,
    gt: () => query,
    order: () => query,
    range: () => query,
    limit: () => query,
    single: () => Promise.resolve({ data: result.data, error: result.error }),
    maybeSingle: () => Promise.resolve({ data: result.data, error: result.error }),
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve({ data: result.data, error: result.error, count: result.count ?? null }).then(resolve, reject),
  };
  return query;
}

const activeLink = {
  id: "link-1",
  organization_id: "org-1",
  status: "ACTIVE",
  expires_at: null,
  public_workspace: "merchant-a",
  public_code: "4821",
};

describe("customer order link schemas", () => {
  it("builds a permanent merchant path", () => {
    expect(customerOrderLinkPath("zoura-parfums", "1234")).toBe(
      "/order/1234/zoura-parfums/WhatsApp-order-form"
    );
    expect(parseCustomerOrderLinkParts(["merchant-a"])).toEqual({ workspace: "merchant-a" });
    expect(parseCustomerOrderLinkParts(["1234", "zoura-parfums", "WhatsApp-order-form"])).toEqual({
      workspace: "zoura-parfums",
      publicId: "1234",
    });
    expect(parseCustomerOrderLinkParts(["Priya-Stores", "0081", "whatsapp-order-form"])).toEqual({
      workspace: "priya-stores",
      publicId: "0081",
    });
  });

  it("normalizes a valid customer submit payload", () => {
    const parsed = submitCustomerOrderLinkSchema.parse({
      customerName: "Rahul",
      phone: "+91 9876543210",
      line1: "12 ABC House",
      city: "Kozhikode",
      state: "Kerala",
      pincode: "673001",
    });
    expect(parsed.customerName).toBe("Rahul");
    expect(parsed.pincode).toBe("673001");
  });
});

describe("getMerchantCollectionLink", () => {
  it("returns the existing ACTIVE merchant URL without creating another", async () => {
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") return thenable({ data: activeLink, error: null });
        throw new Error(table);
      },
    };
    const result = await getMerchantCollectionLink(client as never, ctx);
    expect(result).toMatchObject({
      id: "link-1",
      slug: "merchant-a",
      publicId: "4821",
      status: "ACTIVE",
    });
    expect(result.url).toMatch(/\/order\/4821\/merchant-a\/WhatsApp-order-form$/);
  });

  it("creates one ACTIVE link when the merchant has none", async () => {
    let inserted: Row | null = null;
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") {
          const q = thenable({ data: null, error: null });
          q.insert = (row: Row) => {
            inserted = row;
            q.single = () => Promise.resolve({ data: { id: row.id }, error: null });
            return q;
          };
          return q;
        }
        if (table === "organizations") {
          return thenable({ data: { slug: "priya-stores", name: "Priya Stores" }, error: null });
        }
        if (table === "audit_logs") return thenable({ data: { id: "a1" }, error: null });
        throw new Error(table);
      },
    };
    const result = await getMerchantCollectionLink(client as never, ctx);
    expect(inserted?.status).toBe("ACTIVE");
    expect(inserted?.public_workspace).toBe("priya-stores");
    expect(inserted?.public_code).toBe(hashedCustomerOrderPublicId("org-1"));
    expect(inserted?.expires_at).toBeNull();
    expect(result.url).toMatch(
      new RegExp(`/order/${hashedCustomerOrderPublicId("org-1")}/priya-stores/WhatsApp-order-form$`)
    );
  });
});

describe("getPublicCustomerOrderLink", () => {
  it("stays OPEN for an ACTIVE merchant link", async () => {
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") {
          const q = thenable({ data: activeLink, error: null });
          const originalEq = q.eq as () => unknown;
          q.eq = (column: string, value: unknown) => {
            if (column === "token_hash") expect(value).toBe(HASH);
            return originalEq();
          };
          return q;
        }
        if (table === "organizations") {
          return thenable({ data: { name: "Priya Stores" }, error: null });
        }
        throw new Error(table);
      },
    };
    const view = await getPublicCustomerOrderLink(client as never, TOKEN_REF);
    expect(view.status).toBe("OPEN");
    expect(view.merchantName).toBe("Priya Stores");
  });

  it("resolves a workspace path to the ACTIVE merchant link", async () => {
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") return thenable({ data: activeLink, error: null });
        if (table === "organizations") return thenable({ data: { name: "Merchant A" }, error: null });
        throw new Error(table);
      },
    };
    await expect(getPublicCustomerOrderLink(client as never, PATH_REF)).resolves.toMatchObject({
      status: "OPEN",
      merchantName: "Merchant A",
    });
  });

  it("does not treat a used historical row as the live form", async () => {
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") {
          return thenable({
            data: { ...activeLink, status: "SUBMITTED" },
            error: null,
          });
        }
        throw new Error(table);
      },
    };
    await expect(getPublicCustomerOrderLink(client as never, TOKEN_REF)).resolves.toEqual({ status: "DISABLED" });
  });
});

describe("submitPublicCustomerOrderLink", () => {
  const payload = {
    customerName: "Rahul",
    phone: "9876543210",
    line1: "12 ABC House",
    city: "Kozhikode",
    state: "Kerala",
    pincode: "673001",
  };

  beforeEach(() => {
    vi.mocked(createManualOrder).mockClear();
  });

  it("creates a WHATSAPP order and leaves the merchant link ACTIVE", async () => {
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") return thenable({ data: activeLink, error: null });
        if (table === "audit_logs") return thenable({ data: { id: "a1" }, error: null });
        if (table === "notifications") return thenable({ data: { id: "n1" }, error: null });
        throw new Error(table);
      },
    };

    await expect(submitPublicCustomerOrderLink(client as never, PATH_REF, payload)).resolves.toMatchObject({
      status: "SUBMITTED",
      orderNumber: "#WA-PB-10001",
    });
    expect(createManualOrder).toHaveBeenCalledWith(
      client,
      { organizationId: "org-1", userId: null },
      expect.objectContaining({
        source: "WHATSAPP",
        status: "IMPORTED",
        paymentStatus: "PENDING",
        customer: expect.objectContaining({ name: "Rahul", phone: "9876543210" }),
      }),
      undefined,
      { shippingAmount: 0 }
    );
  });

  it("creates a second order from the same merchant link", async () => {
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") return thenable({ data: activeLink, error: null });
        if (table === "audit_logs") return thenable({ data: { id: "a1" }, error: null });
        if (table === "notifications") return thenable({ data: { id: "n1" }, error: null });
        throw new Error(table);
      },
    };
    await submitPublicCustomerOrderLink(client as never, PATH_REF, payload);
    await submitPublicCustomerOrderLink(client as never, PATH_REF, {
      ...payload,
      customerName: "Anitha",
      phone: "8848772371",
    });
    expect(createManualOrder).toHaveBeenCalledTimes(2);
  });

  it("returns the first result when a storefront submission is retried with the same request id", async () => {
    let storedResponse: Record<string, unknown> | null = null;
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") return thenable({ data: activeLink, error: null });
        if (table === "audit_logs") return thenable({ data: { id: "a1" }, error: null });
        if (table === "notifications") return thenable({ data: { id: "n1" }, error: null });
        if (table === "idempotency_keys") {
          const query = thenable({ data: null, error: null });
          query.maybeSingle = () =>
            Promise.resolve({
              data: storedResponse ? { request_hash: "hash", response: storedResponse } : null,
              error: null,
            });
          query.update = (patch: { response?: Record<string, unknown> }) => {
            if (patch.response) storedResponse = patch.response;
            return query;
          };
          return query;
        }
        throw new Error(table);
      },
    };
    const input = {
      ...payload,
      clientRequestId: "11111111-1111-4111-8111-111111111111",
    };
    const first = await submitPublicCustomerOrderLink(client as never, PATH_REF, input);
    const retried = await submitPublicCustomerOrderLink(client as never, PATH_REF, input);
    expect(retried).toEqual(first);
    expect(createManualOrder).toHaveBeenCalledTimes(1);
  });

  it("creates a catalog WhatsApp order without trusting client prices", async () => {
    vi.mocked(loadCatalogProducts).mockResolvedValueOnce([
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Premium T-Shirt",
        active: true,
        store_visible: true,
        prepaid_enabled: true,
        cod_enabled: true,
        inventory_balances: { on_hand: 5 },
      },
    ] as never);
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") return thenable({ data: activeLink, error: null });
        if (table === "storefront_settings") return thenable({ data: null, error: null });
        if (table === "audit_logs") return thenable({ data: { id: "a1" }, error: null });
        if (table === "notifications") return thenable({ data: { id: "n1" }, error: null });
        throw new Error(table);
      },
    };
    const productId = "11111111-1111-4111-8111-111111111111";
    await submitPublicCustomerOrderLink(client as never, PATH_REF, {
      ...payload,
      paymentPreference: "COD",
      items: [{ productId, quantity: 2 }],
    });
    expect(createManualOrder).toHaveBeenCalledWith(
      client,
      { organizationId: "org-1", userId: null },
      expect.objectContaining({
        source: "WHATSAPP",
        paymentStatus: "PENDING",
        lineItems: [{ productId, quantity: 2 }],
        metadata: expect.objectContaining({
          storefront: expect.objectContaining({ paymentPreference: "COD" }),
        }),
      }),
      expect.any(Array),
      { shippingAmount: 0 }
    );
  });

  it("puts the chosen size on the order, the WhatsApp message and the receipt", async () => {
    const productId = "11111111-1111-4111-8111-111111111111";
    vi.mocked(notifyStorefrontOrderCreated).mockClear();
    vi.mocked(loadCatalogProducts).mockResolvedValueOnce([
      {
        id: productId, name: "Cotton Tee", price: 499, active: true, store_visible: true, prepaid_enabled: true, cod_enabled: true, inventory_balances: { on_hand: 5 },
        group_id: "g1", option_values: { Size: "S" }, product_groups: { name: "Cotton Tee", options: [{ name: "Size", values: ["S", "M"] }] },
      },
    ] as never);
    const client = {
      from: (table: string) => thenable({ data: table === "customer_order_links" ? activeLink : null, error: null }),
    };
    const result = await submitPublicCustomerOrderLink(client as never, PATH_REF, { ...payload, paymentPreference: "COD", items: [{ productId, quantity: 1 }] });
    const call = vi.mocked(createManualOrder).mock.calls[0];
    expect(call[3]).toMatchObject([{ title: "Cotton Tee - S" }]);
    expect(call[2].metadata).toMatchObject({ storefront: { items: [{ name: "Cotton Tee - S" }] } });
    expect(vi.mocked(notifyStorefrontOrderCreated).mock.calls[0][3]).toMatchObject({ items: [{ name: "Cotton Tee - S" }] });
    expect(result).toMatchObject({ items: [{ name: "Cotton Tee - S" }] });
  });

  it("rejects unpublished catalog products", async () => {
    vi.mocked(loadCatalogProducts).mockResolvedValueOnce([
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Hidden Tee",
        active: true,
        store_visible: false,
        inventory_balances: { on_hand: 5 },
      },
    ] as never);
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") return thenable({ data: activeLink, error: null });
        throw new Error(table);
      },
    };
    await expect(
      submitPublicCustomerOrderLink(client as never, PATH_REF, {
        ...payload,
        items: [{ productId: "11111111-1111-4111-8111-111111111111", quantity: 1 }],
      })
    ).rejects.toBeInstanceOf(AppError);
    expect(createManualOrder).not.toHaveBeenCalled();
  });

  describe("delivery charge", () => {
    const productId = "11111111-1111-4111-8111-111111111111";
    const items = [{ productId, quantity: 1 }];
    const DELIVERY = { version: 1, charge: 60, freeAbove: null, codFee: 0 };

    beforeEach(() => {
      vi.mocked(notifyStorefrontOrderCreated).mockClear();
    });

    function store(delivery: unknown, price = 1000, codAdvancePercent = 0) {
      vi.mocked(loadCatalogProducts).mockResolvedValueOnce([
        {
          id: productId,
          name: "Lamp",
          price,
          active: true,
          store_visible: true,
          prepaid_enabled: true,
          cod_enabled: true,
          cod_advance_percent: codAdvancePercent,
          inventory_balances: { on_hand: 5 },
        },
      ] as never);
      return {
        from: (table: string) => {
          if (table === "customer_order_links") return thenable({ data: activeLink, error: null });
          if (table === "storefront_settings") return thenable({ data: { delivery }, error: null });
          if (table === "products") return thenable({ data: [], error: null });
          return thenable({ data: null, error: null });
        },
      } as never;
    }

    const cod = { ...payload, paymentPreference: "COD" as const, items };
    const savedOrder = () => {
      const call = vi.mocked(createManualOrder).mock.calls[0];
      return { storefront: (call[2].metadata as { storefront: Record<string, unknown> }).storefront, options: call[4] };
    };

    it("saves the store's charge on the order, its quote and the shopper's message", async () => {
      const result = await submitPublicCustomerOrderLink(store({ ...DELIVERY, codFee: 40 }), PATH_REF, cod);
      expect(savedOrder()).toMatchObject({
        options: { shippingAmount: 100 },
        storefront: { total: 1100, amountOnDelivery: 1100, expectedAdvance: 0, delivery: { charge: 60, codFee: 40, total: 100 } },
      });
      expect(result).toMatchObject({ total: 1100, codAmount: 1100, advanceAmount: 0 });
      expect(notifyStorefrontOrderCreated).toHaveBeenCalledWith(
        expect.anything(),
        "org-1",
        "order-1",
        expect.objectContaining({ total: 1100, codAmount: 1100, deliveryAmount: 100 })
      );
    });

    it("keeps the advance on goods and leaves delivery for the door", async () => {
      await submitPublicCustomerOrderLink(store(DELIVERY, 1000, 20), PATH_REF, cod);
      expect(savedOrder().storefront).toMatchObject({ total: 1060, expectedAdvance: 200, amountOnDelivery: 860 });
    });

    it("saves nothing about delivery for a store that does not charge", async () => {
      await submitPublicCustomerOrderLink(store({}), PATH_REF, cod);
      expect(savedOrder().options).toEqual({ shippingAmount: 0 });
      expect(savedOrder().storefront).toMatchObject({ total: 1000, amountOnDelivery: 1000 });
      expect(savedOrder().storefront).not.toHaveProperty("delivery");
    });

    it.each([
      ["the full total of a prepaid order", "PREPAID", 0, { kind: "FULL", amountDue: 1060, orderTotal: 1060 }],
      ["the goods advance of a COD order", "COD", 20, { kind: "COD_ADVANCE", amountDue: 200, orderTotal: 1060 }],
    ] as const)("charges %s online", async (_name, paymentPreference, advancePercent, amounts) => {
      const session = { provider: "RAZORPAY" } as unknown as Awaited<ReturnType<typeof createStorefrontPayment>>;
      vi.mocked(assertOnlinePaymentAvailable).mockResolvedValueOnce("RAZORPAY");
      vi.mocked(createStorefrontPayment).mockClear().mockResolvedValueOnce(session);
      const result = await submitPublicCustomerOrderLink(store(DELIVERY, 1000, advancePercent), PATH_REF, {
        ...cod,
        paymentPreference,
        payOnline: true,
      });
      expect(createStorefrontPayment).toHaveBeenCalledTimes(1);
      expect(createStorefrontPayment).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ provider: "RAZORPAY", orderId: "order-1", ...amounts })
      );
      expect(savedOrder()).toMatchObject({ options: { shippingAmount: 60 }, storefront: { onlinePayment: amounts } });
      expect(result).toMatchObject({ total: 1060, delivery: { charge: 60, codFee: 0, total: 60 }, onlinePayment: { session, error: null } });
    });

    it("answers with the delivery saved on the order, and 0 when none was charged", async () => {
      const charged = await submitPublicCustomerOrderLink(store({ ...DELIVERY, codFee: 40 }), PATH_REF, cod);
      expect(charged).toMatchObject({ delivery: savedOrder().storefront.delivery });
      expect(charged).toMatchObject({ delivery: { charge: 60, codFee: 40, total: 100 } });
      const waived = await submitPublicCustomerOrderLink(store({ ...DELIVERY, freeAbove: 500 }), PATH_REF, cod);
      expect(waived).toMatchObject({ total: 1000, delivery: { charge: 0, codFee: 0, total: 0 } });
    });

    it("repeats the first order's delivery for the same request id after the charge changed", async () => {
      let stored: unknown = null;
      const withKeys = (client: { from: (table: string) => unknown }) => ({
        from: (table: string) => {
          if (table !== "idempotency_keys") return client.from(table);
          const query = thenable({ data: stored ? { request_hash: "hash", response: stored } : null, error: null });
          query.update = (patch: { response: unknown }) => {
            stored = patch.response;
            return query;
          };
          return query;
        },
      });
      const input = { ...cod, clientRequestId: "33333333-3333-4333-8333-333333333333" };
      const first = await submitPublicCustomerOrderLink(withKeys(store(DELIVERY)) as never, PATH_REF, input);
      const again = await submitPublicCustomerOrderLink(withKeys(store({ ...DELIVERY, charge: 80 })) as never, PATH_REF, input);
      vi.mocked(loadCatalogProducts).mockReset().mockResolvedValue([]);
      expect(first).toMatchObject({ delivery: { charge: 60, codFee: 0, total: 60 } });
      expect(again).toEqual(first);
      stored = { status: "SUBMITTED", orderNumber: "#WA-PB-9", total: 900 };
      expect(await submitPublicCustomerOrderLink(withKeys(store(DELIVERY)) as never, PATH_REF, input)).toEqual(stored);
      vi.mocked(loadCatalogProducts).mockReset().mockResolvedValue([]);
    });

    it("ignores a delivery amount sent by the browser", async () => {
      const extra = { shippingAmount: 0, shipping_amount: 0, delivery: { total: 0 } };
      expect(submitCustomerOrderLinkSchema.parse({ ...cod, ...extra })).toEqual(submitCustomerOrderLinkSchema.parse(cod));
      await submitPublicCustomerOrderLink(store(DELIVERY), PATH_REF, { ...cod, ...extra });
      expect(savedOrder().options).toEqual({ shippingAmount: 60 });
    });

    it("needs online payment when only delivery is due on a free item", async () => {
      await expect(
        submitPublicCustomerOrderLink(store(DELIVERY, 0), PATH_REF, { ...payload, paymentPreference: "PREPAID", payOnline: true, items })
      ).rejects.toThrow("Online payment is not available");
      expect(createManualOrder).not.toHaveBeenCalled();
    });

    it.each([
      ["is added", {}, DELIVERY],
      ["is raised", DELIVERY, { ...DELIVERY, charge: 80 }],
      ["is removed", DELIVERY, {}],
      ["gets a COD fee", {}, { ...DELIVERY, charge: 0, codFee: 40 }],
    ])("asks for review when the charge %s after the quote", async (_name, before, after) => {
      const { quoteVersion } = await quotePublicStorePayment(store(before), "org-1", items, "COD");
      await expect(
        submitPublicCustomerOrderLink(store(after), PATH_REF, { ...cod, quoteVersion })
      ).rejects.toMatchObject({ code: "CONFLICT", message: "Prices changed. Review the updated quote before placing your order." });
      expect(createManualOrder).not.toHaveBeenCalled();
    });

    it("accepts the quote the shopper reviewed", async () => {
      const quote = await quotePublicStorePayment(store(DELIVERY), "org-1", items, "COD");
      const result = await submitPublicCustomerOrderLink(store(DELIVERY), PATH_REF, { ...cod, quoteVersion: quote.quoteVersion });
      expect(result).toMatchObject({ total: quote.total, codAmount: quote.amountOnDelivery });
    });
  });

  describe("online payment without a usable gateway", () => {
    const productId = "11111111-1111-4111-8111-111111111111";

    function storeClient() {
      const reserved: unknown[] = [];
      const client = {
        from: (table: string) => {
          if (table === "customer_order_links") return thenable({ data: activeLink, error: null });
          if (table === "storefront_settings") return thenable({ data: null, error: null });
          if (table === "audit_logs") return thenable({ data: { id: "a1" }, error: null });
          if (table === "notifications") return thenable({ data: { id: "n1" }, error: null });
          if (table.startsWith("merchant_payment")) return thenable({ data: null, error: null });
          if (table === "idempotency_keys") {
            const query = thenable({ data: null, error: null });
            query.insert = (row: unknown) => {
              reserved.push(row);
              return query;
            };
            return query;
          }
          throw new Error(table);
        },
      };
      return { client, reserved };
    }

    function submit(client: unknown, paymentPreference: "COD" | "PREPAID", codAdvancePercent = 0) {
      vi.mocked(loadCatalogProducts).mockResolvedValueOnce([
        {
          id: productId,
          name: "Premium T-Shirt",
          price: 499,
          active: true,
          store_visible: true,
          prepaid_enabled: true,
          cod_enabled: true,
          cod_advance_percent: codAdvancePercent,
          inventory_balances: { on_hand: 5 },
        },
      ] as never);
      return submitPublicCustomerOrderLink(client as never, PATH_REF, {
        ...payload,
        clientRequestId: "22222222-2222-4222-8222-222222222222",
        paymentPreference,
        payOnline: true,
        items: [{ productId, quantity: 1 }],
      });
    }

    it("still takes a COD order with nothing due now", async () => {
      const { client } = storeClient();
      const result = await submit(client, "COD");
      expect(result).toMatchObject({ status: "SUBMITTED", paymentMethod: "Cash on delivery", codAmount: 499 });
      expect(result).not.toHaveProperty("onlinePayment");
      expect(createManualOrder).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["a prepaid order", "PREPAID", 0],
      ["a COD order with an advance", "COD", 20],
    ] as const)("rejects %s before saving anything", async (_name, preference, advancePercent) => {
      const { client, reserved } = storeClient();
      await expect(submit(client, preference, advancePercent)).rejects.toThrow("Online payment is not available");
      expect(reserved).toEqual([]);
      expect(createManualOrder).not.toHaveBeenCalled();
    });
  });
});

describe("listWhatsAppPendingOrders", () => {
  it("says which orders came from the store and what delivery they paid", async () => {
    const row = { order_number: "WA-1", source: "WHATSAPP", total_amount: 1080, created_at: "2026-12-23T00:00:00Z", customers: null, addresses: null };
    const storefront = { paymentPreference: "COD", delivery: { charge: 50, codFee: 30 } };
    const query = thenable({
      data: [
        { ...row, id: "store", shipping_amount: 80, metadata: { storefront } },
        { ...row, id: "link", shipping_amount: 0, metadata: {} },
      ],
      error: null,
    });
    const select = vi.fn<(columns: string) => unknown>(() => query);
    const pending = await listWhatsAppPendingOrders({ from: () => ({ select }) } as never, ctx);
    expect(select.mock.calls[0][0]).toContain("shipping_amount");
    expect(pending.map(({ sourceLabel, deliveryLines }) => ({ sourceLabel, deliveryLines }))).toEqual([
      { sourceLabel: "STORE", deliveryLines: [{ label: "Delivery", amount: 50 }, { label: "COD fee", amount: 30 }] },
      { sourceLabel: "WHATSAPP", deliveryLines: [] },
    ]);
  });
});

describe("lookupPublicOrderLinkPincode", () => {
  beforeEach(() => {
    vi.mocked(indiaPostFromRow).mockReset();
  });

  it("returns India Post office city and state for an ACTIVE link", async () => {
    vi.mocked(indiaPostFromRow).mockReturnValue({
      searchPostOffices: vi.fn(async () => [
        {
          office_id: "22660454",
          office_name: "Kozhikode H.O",
          city_name: "Kozhikode",
          state_name: "Kerala",
          office_type_code: "HO",
          delivery_office_flag: true,
        },
      ]),
    } as never);
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") return thenable({ data: activeLink, error: null });
        if (table === "india_post_connections") {
          return thenable({
            data: { encrypted_username: "user", encrypted_password: "pass" },
            error: null,
          });
        }
        throw new Error(table);
      },
    };
    await expect(lookupPublicOrderLinkPincode(client as never, PATH_REF, "673001")).resolves.toEqual({
      pincode: "673001",
      offices: [{ name: "Kozhikode H.O", city: "Kozhikode", state: "Kerala" }],
    });
  });
});

describe("confirmLegacyCustomerOrderLink", () => {
  const submitted: Row = {
    id: "link-1",
    organization_id: "org-1",
    status: "SUBMITTED",
    expires_at: "2099-01-01T00:00:00.000Z",
    customer_name: "Rahul",
    phone: "9876543210",
    line1: "12 ABC House",
    line2: null,
    city: "Kozhikode",
    state: "Kerala",
    pincode: "673001",
    opened_at: null,
    submitted_at: "2026-10-06T00:00:00.000Z",
    confirmed_at: null,
    disabled_at: null,
    order_id: null,
    created_at: "2026-10-06T00:00:00.000Z",
    updated_at: "2026-10-06T00:00:00.000Z",
  };

  beforeEach(() => {
    vi.mocked(createManualOrder).mockClear();
    vi.mocked(confirmWhatsAppOrder).mockClear();
  });

  it("creates a WHATSAPP order for a historical one-time submission", async () => {
    const client = {
      from: (table: string) => {
        if (table === "customer_order_links") {
          const q = thenable({ data: submitted, error: null });
          q.update = () => thenable({ data: { ...submitted, status: "CONFIRMED" }, error: null });
          return q;
        }
        if (table === "audit_logs") return thenable({ data: { id: "a1" }, error: null });
        throw new Error(table);
      },
    };
    const body = confirmCustomerOrderLinkSchema.parse({ paymentType: "COD", amount: 499 });
    const result = await confirmLegacyCustomerOrderLink(client as never, ctx, "link-1", body);
    expect(createManualOrder).toHaveBeenCalledWith(
      client,
      ctx,
      expect.objectContaining({
        source: "WHATSAPP",
        paymentStatus: "COD",
        status: "READY",
      })
    );
    expect(result.order).toMatchObject({ id: "order-1" });
  });
});
