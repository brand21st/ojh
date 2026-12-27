import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantContext } from "@/lib/api/context";

const searchPostOffices = vi.fn();
vi.mock("@/modules/india-post/provider", () => ({ indiaPostFromRow: () => ({ searchPostOffices }) }));

const { validateOrdersForBooking } = await import("@/modules/india-post/bulk-booking");

const ctx = { organizationId: "org-1" } as TenantContext;
const office = (office_id: number, pincode: number) => ({
  office_id,
  office_name: `Office ${pincode}`,
  office_type_code: "PO",
  pincode,
  city_name: "Kochi",
  state_name: "Kerala",
  delivery_flag: true,
});

function order(id: string, pincode: string) {
  return {
    id,
    order_number: `#${id}`,
    status: "READY",
    payment_status: "PAID",
    source: "MANUAL",
    total: 500,
    parcel_weight_mode: "MANUAL",
    parcel_weight_grams: 500,
    order_line_items: [{ quantity: 1, weight_grams: 500 }],
    shipments: [],
    shipping_address: { name: "Asha", line1: "House 1", line2: "Main Road", city: "Kochi", state: "Kerala", pincode, phone: "9876543210" },
  };
}

/** A shop whose own address PIN (676101) is not its saved post office's PIN (682311). */
function shop(orders: unknown[], office_id: string | null = "22660454") {
  const tables: Record<string, unknown> = {
    orders,
    india_post_connections: { status: "CONNECTED", bulk_customer_id: "1000000001", contract_id: "40000001", default_length_cm: 20, default_width_cm: 15, default_height_cm: 5 },
    pickup_locations: { pincode: "682311", office_id },
    organizations: { name: "Shop", phone: "9876543211", line1: "Shop 1", line2: "Road", city: "Tirur", state: "Kerala", pincode: "676101" },
    shopify_stores: null,
    india_post_contracts: [{ service_code: "SP", contract_id: "40000001", is_active: true }],
  };
  return {
    from(table: string) {
      const answer = { data: tables[table] ?? null, error: null };
      const query: unknown = new Proxy({}, {
        get: (_target, name) =>
          name === "then" ? (done: (value: unknown) => unknown) => Promise.resolve(answer).then(done) : () => query,
      });
      return query;
    },
  } as unknown as SupabaseClient;
}

const check = (db: SupabaseClient, ids: string[]) => validateOrdersForBooking(db, ctx, ids);
const originProblems = (result: Awaited<ReturnType<typeof check>>) =>
  result.issues.filter((issue) => /own post office PIN/.test(issue.error)).map((issue) => issue.orderId);

describe("checking many orders against the shop's post office", () => {
  beforeEach(() => {
    searchPostOffices.mockReset();
    searchPostOffices.mockImplementation(async (pin: string) =>
      pin === "682311" ? [office(22660454, 682311)] : [office(11110000, Number(pin))]
    );
  });

  it("holds back only the order going to the shop's own post office PIN, wherever it is in the list", async () => {
    const own = order("own", "682311"), a = order("a", "560001"), b = order("b", "110001");
    for (const list of [[own, a, b], [a, own, b], [a, b, own]]) {
      const result = await check(shop(list), ["own", "a", "b"]);
      expect(result.rows).toHaveLength(3);
      expect(originProblems(result)).toEqual(["own"]);
      expect(result.rows.find((row) => row.orderId === "own")?.valid).toBe(false);
      expect(result.issues.filter((issue) => issue.orderId !== "own" && issue.field === "receiver_pincode")).toEqual([]);
      expect(result.rows.filter((row) => row.valid).map((row) => row.orderId).sort()).toEqual(["a", "b"]);
      expect(result).toMatchObject({ total: 3, valid: 2, invalid: 1 });
    }
  });

  it("asks India Post about two PINs at most, however many orders are checked", async () => {
    const orders = Array.from({ length: 40 }, (_, i) => order(`o${i}`, String(560001 + i)));
    await check(shop([...orders, order("x", "682311"), order("y", "682311")]), [...orders.map((row) => row.id), "x", "y"]);
    expect(new Set(searchPostOffices.mock.calls.map(([pin]) => pin))).toEqual(new Set(["676101", "682311"]));
    expect(searchPostOffices).toHaveBeenCalledTimes(2);
  });

  it("still refuses every order when the shop has no post office saved", async () => {
    const result = await check(shop([order("a", "560001"), order("b", "110001")], null), ["a", "b"]);
    expect(result).toMatchObject({ valid: 0, invalid: 2 });
    expect(result.issues.map((issue) => issue.category)).toEqual(["POSTBUS_CONFIG", "POSTBUS_CONFIG"]);
  });
});
