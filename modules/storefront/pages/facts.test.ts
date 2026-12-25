import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSection } from "@/modules/storefront/layout/schema";
import { automaticAnswers, factsForSections, type StoreFacts } from "@/modules/storefront/pages/facts";
import { loadStoreFacts } from "@/modules/storefront/pages/load-facts";

const state = vi.hoisted(() => ({ provider: null as string | null, providerClient: null as unknown }));
const admin = { admin: true };
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/modules/merchant-payments/checkout", () => ({
  storefrontOnlinePaymentProvider: async (client: unknown) => {
    state.providerClient = client;
    return state.provider;
  },
}));

const facts = (patch: Partial<StoreFacts> = {}): StoreFacts => ({
  contact: { whatsapp: "9876543210", phone: "98765 43210", email: "hi@tekiom.in", addressLines: ["12 MG Road", "Kochi, Kerala, 682001", "India"] },
  delivery: { version: 1, charge: 60, freeAbove: null, codFee: 0 },
  cod: "all",
  prepaid: "all",
  codAdvance: false,
  onlinePayment: true,
  returnsPolicy: true,
  ...patch,
});
const faq = (patch = {}) => makeSection("faq", "faq", patch).settings;
const answer = (id: string, patch: Partial<StoreFacts>) => automaticAnswers(faq(), facts(patch)).find((item) => item.id === id)?.answer;

describe("automaticAnswers", () => {
  it("asks the four questions in order", () => {
    expect(automaticAnswers(faq(), facts()).map(({ id, question }) => [id, question])).toEqual([
      ["delivery", "How much is delivery?"],
      ["payment", "How can I pay?"],
      ["tracking", "How do I track my order?"],
      ["returns", "Can I return an item?"],
    ]);
  });

  it.each([
    [{ charge: 0, freeAbove: null, codFee: 0 }, "all", "Delivery is free."],
    [{ charge: 0, freeAbove: 999, codFee: 0 }, "all", "Delivery is free."],
    [{ charge: 60, freeAbove: null, codFee: 0 }, "all", "Delivery is ₹60."],
    [{ charge: 60, freeAbove: 999, codFee: 0 }, "all", "Delivery is ₹60. It is free on orders of ₹999 or more."],
    [{ charge: 60, freeAbove: null, codFee: 40 }, "some", "Delivery is ₹60. Cash on delivery adds ₹40."],
    [{ charge: 0, freeAbove: null, codFee: 40 }, "all", "Delivery is free. Cash on delivery adds ₹40."],
    [{ charge: 60, freeAbove: null, codFee: 40 }, "none", "Delivery is ₹60."],
  ] as const)("describes delivery %o with COD on %s", (delivery, cod, expected) => {
    expect(answer("delivery", { delivery: { version: 1, ...delivery }, cod })).toBe(expected);
  });

  it.each([
    [{}, "Cash on delivery is available. You can pay online by UPI, card, net banking or wallet."],
    [{ onlinePayment: false }, "Cash on delivery is available. You can prepay the seller directly."],
    [
      { cod: "some", prepaid: "some" },
      "Cash on delivery is available on selected products. You can pay online by UPI, card, net banking or wallet on selected products.",
    ],
    [{ cod: "none", prepaid: "some", onlinePayment: false }, "You can prepay the seller directly on selected products."],
    [{ prepaid: "none", codAdvance: true }, "Cash on delivery is available. Some cash on delivery orders need part of the amount in advance."],
    [{ cod: "none", codAdvance: true }, "You can pay online by UPI, card, net banking or wallet."],
    [{ cod: "none", prepaid: "none", codAdvance: true }, undefined],
  ] as Array<[Partial<StoreFacts>, string | undefined]>)("describes payment for %o", (patch, expected) => {
    expect(answer("payment", patch)).toBe(expected);
  });

  it("links tracking to the site and returns to the store", () => {
    expect(automaticAnswers(faq(), facts()).slice(2)).toMatchObject([
      { answer: "Open order tracking and enter your tracking number.", link: { label: "Order tracking", href: "/track", scope: "site" } },
      { answer: "Please read our returns policy.", link: { label: "Returns policy", href: "/returns", scope: "store" } },
    ]);
  });

  it("says nothing about returns without a published policy", () => {
    expect(answer("returns", { returnsPolicy: false })).toBeUndefined();
  });

  it.each([
    ["autoDelivery", "delivery"],
    ["autoPayment", "payment"],
    ["autoTracking", "tracking"],
    ["autoReturns", "returns"],
  ])("%s off removes only its answer", (key, id) => {
    const ids = automaticAnswers(faq({ [key]: false }), facts()).map((item) => item.id);
    expect(ids).toHaveLength(3);
    expect(ids).not.toContain(id);
  });
});

describe("factsForSections", () => {
  const contact = (id: string, patch = {}) => makeSection("contact_details", id, patch);

  it("is null without a visible contact or FAQ section", () => {
    expect(factsForSections([makeSection("hero"), { ...makeSection("faq"), visible: false }, { ...contact("c"), visible: false }], facts())).toBeNull();
  });

  it("blanks a value every visible contact section hides", () => {
    const sections = [contact("a", { showEmail: false }), contact("b", { showEmail: false }), { ...contact("c"), visible: false }];
    expect(factsForSections(sections, facts())).toEqual({ ...facts(), contact: { ...facts().contact, email: null } });
  });

  it("keeps a value one visible contact section shows", () => {
    expect(factsForSections([contact("a", { showEmail: false }), contact("b", { showPhone: false })], facts())).toEqual(facts());
  });

  it("blanks every contact value for a page with only questions", () => {
    expect(factsForSections([makeSection("faq")], facts())).toEqual({ ...facts(), contact: { whatsapp: null, phone: null, email: null, addressLines: [] } });
  });
});

type Product = { organization_id: string; active: boolean; store_visible: boolean; cod_enabled: boolean; prepaid_enabled: boolean; cod_advance_percent: number };
type Row = Record<string, unknown>;

function database(products: Product[], rows: Record<string, Row | null> = {}, failing?: string) {
  const from = (table: string) => {
    let found: Row[] = table === "products" ? products : [rows[table] ?? null].filter((row) => row !== null);
    let head = false;
    let max = 1000;
    const query = {
      select: (_columns: string, options?: { head?: boolean }) => ((head = Boolean(options?.head)), query),
      eq: (column: string, value: unknown) => ((found = table === "products" ? found.filter((row) => row[column] === value) : found), query),
      gt: (column: string, value: number) => ((found = found.filter((row) => Number(row[column]) > value)), query),
      limit: (count: number) => ((max = count), query),
      maybeSingle: async () => (failing === table ? { data: null, error: { message: "boom" } } : { data: found[0] ?? null, error: null }),
      then: (ok: (value: unknown) => unknown, bad?: (reason: unknown) => unknown) => {
        // A failed HEAD request can come back without an error, only a missing count.
        const result = failing === "counts" && head ? { data: null, count: null, error: null } : failing === table ? { data: null, count: null, error: { message: "boom" } } : { data: head ? null : found.slice(0, max), count: head ? found.length : null, error: null };
        return Promise.resolve(result).then(ok, bad);
      },
    };
    return query;
  };
  return { from } as never;
}

const product = (patch: Partial<Product> = {}): Product => ({
  organization_id: "org-1", active: true, store_visible: true, cod_enabled: true, prepaid_enabled: true, cod_advance_percent: 0, ...patch,
});
const store = {
  organizations: { name: "Tekiom", phone: " 98765 43210 ", line1: "12 MG Road", line2: null, city: "Kochi", state: "Kerala", pincode: "682001" },
  invoice_settings: { business_email: "hi@tekiom.in" },
  organization_policies: { returns_body: "7 days.", returns_enabled: true },
  storefront_settings: { delivery: { version: 1, charge: 60, freeAbove: 999, codFee: 40 } },
};

describe("loadStoreFacts", () => {
  beforeEach(() => {
    state.provider = null;
  });

  it("reads the business profile, delivery, returns policy and gateway", async () => {
    state.provider = "RAZORPAY";
    await expect(loadStoreFacts(database([product()], store), "org-1")).resolves.toEqual(
      facts({ delivery: { version: 1, charge: 60, freeAbove: 999, codFee: 40 } })
    );
    expect(state.providerClient).toBe(admin);
  });

  it("counts every visible product, not only the first 80", async () => {
    const products = [
      ...Array.from({ length: 100 }, () => product({ prepaid_enabled: false })),
      product({ cod_enabled: false, prepaid_enabled: true }),
      product({ prepaid_enabled: false, cod_advance_percent: 20 }),
    ];
    await expect(loadStoreFacts(database(products, store), "org-1")).resolves.toMatchObject({ cod: "some", prepaid: "some", codAdvance: true });
  });

  it("ignores hidden, inactive and other stores' products, and advances on products without COD", async () => {
    const products = [
      product({ prepaid_enabled: false }),
      product({ cod_enabled: false, cod_advance_percent: 50, store_visible: false }),
      product({ cod_enabled: false, active: false }),
      product({ cod_enabled: false, organization_id: "org-2" }),
    ];
    await expect(loadStoreFacts(database(products, store), "org-1")).resolves.toMatchObject({ cod: "all", prepaid: "none", codAdvance: false });
    await expect(loadStoreFacts(database([product({ cod_enabled: false, cod_advance_percent: 50 })], store), "org-1")).resolves.toMatchObject({ cod: "none", codAdvance: false });
  });

  it("claims nothing for a store with no details or products", async () => {
    await expect(loadStoreFacts(database([]), "org-1")).resolves.toEqual({
      contact: { whatsapp: null, phone: null, email: null, addressLines: [] },
      delivery: { version: 1, charge: 0, freeAbove: null, codFee: 0 },
      cod: "none", prepaid: "none", codAdvance: false, onlinePayment: false, returnsPolicy: false,
    });
  });

  it.each([{ returns_body: "7 days.", returns_enabled: false }, { returns_body: "  ", returns_enabled: true }])("has no returns policy for %o", async (policies) => {
    await expect(loadStoreFacts(database([product()], { ...store, organization_policies: policies }), "org-1")).resolves.toMatchObject({ returnsPolicy: false });
  });

  it.each(["organizations", "invoice_settings", "organization_policies", "storefront_settings", "products", "counts"])("throws when reading %s fails", async (table) => {
    await expect(loadStoreFacts(database([product()], store, table), "org-1")).rejects.toThrow("Could not load store details. Try again.");
  });
});
