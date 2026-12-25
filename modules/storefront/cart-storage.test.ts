import { beforeEach, describe, expect, it } from "vitest";
import type { CartLine, StoreBundle, StoreProduct } from "@/components/storefront/store-types";
import { ApiError } from "@/lib/hooks/use-api";
import { bundleCartLine } from "@/modules/storefront/cart";
import { CART_TTL_MS, isMissingProduct, mergeRefreshedCart, readCart, writeCart } from "@/modules/storefront/cart-storage";
import { cartProduct } from "@/modules/storefront/variants";

const KEY = "postbus-store-cart:demo";
const NOW = 1_790_000_000_000;

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, value),
  };
}

function blockedStorage(): Storage {
  const fail = () => {
    throw new Error("Storage is blocked");
  };
  return { length: 0, clear: fail, getItem: fail, key: fail, removeItem: fail, setItem: fail };
}

function product(id: string, changes: Partial<StoreProduct> = {}): StoreProduct {
  return { id, name: id, sku: id, description: null, price: 500, compareAtPrice: null, discountPercent: null, imageUrls: [], onHand: 10, inStock: true, prepaidEnabled: true, codEnabled: true, ...changes };
}

function line(id: string, quantity = 1): CartLine {
  return { product: product(id), quantity };
}

function bundle(id: string): StoreBundle {
  return { id, name: "Pair", pricingMode: "FIXED", priceValue: 800, total: 800, subtotal: 1000, savings: 200, components: [{ product: product("a"), quantity: 1 }, { product: product("b"), quantity: 1 }] };
}

describe("saved cart", () => {
  let local: Storage;
  let session: Storage;
  beforeEach(() => {
    local = memoryStorage();
    session = memoryStorage();
  });

  it("restores a saved cart", () => {
    writeCart(local, KEY, [line("a", 2), line("b"), bundleCartLine(bundle("x"))], NOW);
    expect(JSON.parse(local.getItem(KEY)!)).toMatchObject({ v: 1, savedAt: NOW });
    expect(readCart(local, session, KEY, NOW + 1000).map((item) => [item.product.id, item.quantity])).toEqual([["a", 2], ["b", 1], ["bundle:x", 1]]);
  });

  it("drops a cart older than 30 days", () => {
    writeCart(local, KEY, [line("a")], NOW);
    expect(readCart(local, session, KEY, NOW + CART_TTL_MS)).toHaveLength(1);
    expect(readCart(local, session, KEY, NOW + CART_TTL_MS + 1)).toEqual([]);
    expect(local.getItem(KEY)).toBeNull();
  });

  it("moves an old session cart", () => {
    session.setItem(KEY, JSON.stringify([line("a", 3)]));
    expect(readCart(local, session, KEY, NOW)).toEqual([line("a", 3)]);
    expect(session.getItem(KEY)).toBeNull();
    expect(readCart(local, session, KEY, NOW)).toEqual([line("a", 3)]);
  });

  it("keeps the old session cart when it cannot be moved", () => {
    session.setItem(KEY, JSON.stringify([line("a", 3)]));
    const full = { ...memoryStorage(), setItem: () => { throw new Error("Storage is full"); } };
    expect(readCart(full, session, KEY, NOW)).toEqual([line("a", 3)]);
    expect(readCart(full, session, KEY, NOW)).toEqual([line("a", 3)]);
  });

  it("does not bring back an old session cart once a cart is saved", () => {
    session.setItem(KEY, JSON.stringify([line("old")]));
    writeCart(local, KEY, [], NOW);
    expect(readCart(local, session, KEY, NOW)).toEqual([]);
    local.removeItem(KEY);
    expect(readCart(local, session, KEY, NOW)).toEqual([]);
  });

  it("ignores damaged data", () => {
    local.setItem(KEY, "{bad");
    expect(readCart(local, session, KEY, NOW)).toEqual([]);
    expect(local.getItem(KEY)).toBeNull();
    session.setItem(KEY, "{bad");
    expect(readCart(local, session, KEY, NOW)).toEqual([]);
    expect(session.getItem(KEY)).toBeNull();
    for (const damaged of ["null", "[]", '{"v":1,"savedAt":1}', '{"v":1,"lines":[]}']) {
      local.setItem(KEY, damaged);
      expect(readCart(local, session, KEY, NOW)).toEqual([]);
      expect(local.getItem(KEY)).toBeNull();
    }
    local.setItem(KEY, JSON.stringify({ v: 1, savedAt: NOW, lines: [null, { quantity: 1 }, { ...line("a"), quantity: 0 }, line("b")] }));
    expect(readCart(local, session, KEY, NOW)).toEqual([line("b")]);
  });

  it("survives blocked storage", () => {
    expect(readCart(blockedStorage(), blockedStorage(), KEY, NOW)).toEqual([]);
    expect(() => writeCart(blockedStorage(), KEY, [line("a")], NOW)).not.toThrow();
  });
});

describe("mergeRefreshedCart", () => {
  it("drops deleted products, keeps failed ones", () => {
    expect(mergeRefreshedCart([line("gone"), line("failed", 2)], new Map([["gone", null]]))).toEqual([line("failed", 2)]);
  });

  it("updates price and caps quantity", () => {
    const [updated] = mergeRefreshedCart([line("a", 5)], new Map([["a", product("a", { price: 450, onHand: 2 })]]));
    expect(updated.product.price).toBe(450);
    expect(updated.quantity).toBe(2);
    expect(mergeRefreshedCart([line("a", 5)], new Map([["a", product("a", { onHand: 0, inStock: false })]]))).toEqual([]);
  });

  it("keeps lines added during a refresh", () => {
    const added = line("new", 2);
    const result = mergeRefreshedCart([line("a"), added], new Map([["a", product("a")]]));
    expect(result[1]).toBe(added);
  });

  it("keeps the exact variant, without its group", () => {
    const group = { id: "tee", name: "Tee", minPrice: 450, maxPrice: 500, variantIds: ["a", "b"], inStock: true, optionCount: 1 };
    const [updated] = mergeRefreshedCart([line("a")], new Map([["a", cartProduct(product("a", { price: 450, group }))]]));
    expect(updated.product).toEqual(product("a", { price: 450 }));
  });

  it("never changes a bundle, even when its id was refreshed", () => {
    const pair = bundleCartLine(bundle("x"));
    expect(mergeRefreshedCart([pair], new Map([[pair.product.id, null]]))).toEqual([pair]);
    expect(mergeRefreshedCart([pair], new Map([[pair.product.id, product("x", { onHand: 0 })]]))[0]).toBe(pair);
  });
});

describe("isMissingProduct", () => {
  const notFound = (details: unknown) => new ApiError("Not found", 404, [{ code: "RESOURCE_NOT_FOUND", details }]);

  it("is true only when the store says this product is gone", () => {
    expect(isMissingProduct(notFound({ productId: "a" }), "a")).toBe(true);
    // A paused store or a dead link is also a 404, but the cart must survive it.
    expect(isMissingProduct(notFound(null), "a")).toBe(false);
    expect(isMissingProduct(new ApiError("Too many requests", 429, [{ code: "RATE_LIMITED" }]), "a")).toBe(false);
    expect(isMissingProduct(new TypeError("Failed to fetch"), "a")).toBe(false);
  });
});
