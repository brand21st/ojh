import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/lib/hooks/use-api";
import { clearPendingOrder, PENDING_ORDER_TTL_MS, provesNoOrder, readPendingOrder, savePendingOrder } from "@/modules/storefront/pending-order";

const KEY = "postbus-store-pending-order:demo";
const NOW = 1_790_000_000_000;

function storage(): Storage {
  const values = new Map<string, string>();
  return { length: 0, key: () => null, clear: () => values.clear(), getItem: (key) => values.get(key) ?? null, removeItem: (key) => void values.delete(key), setItem: (key, value) => void values.set(key, value) };
}

const apiError = (status: number, code: string, message = "Nope") => new ApiError(message, status, [{ code }]);

describe("pending order marker", () => {
  let local: Storage;
  beforeEach(() => {
    local = storage();
  });

  it("stores only the start time", () => {
    savePendingOrder(local, KEY, NOW);
    expect(local.getItem(KEY)).toBe(String(NOW));
    expect(readPendingOrder(local, KEY, NOW + 1000)).toBe(NOW);
    clearPendingOrder(local, KEY);
    expect(readPendingOrder(local, KEY, NOW)).toBeNull();
  });

  it("removes a marker after 24 hours, and a damaged one", () => {
    savePendingOrder(local, KEY, NOW);
    expect(readPendingOrder(local, KEY, NOW + PENDING_ORDER_TTL_MS - 1)).toBe(NOW);
    expect(readPendingOrder(local, KEY, NOW + PENDING_ORDER_TTL_MS)).toBeNull();
    expect(local.getItem(KEY)).toBeNull();
    local.setItem(KEY, "{bad");
    expect(readPendingOrder(local, KEY, NOW)).toBeNull();
    expect(local.getItem(KEY)).toBeNull();
  });

  it("survives blocked storage", () => {
    const fail = () => {
      throw new Error("Storage is blocked");
    };
    const blocked: Storage = { length: 0, key: fail, clear: fail, getItem: fail, removeItem: fail, setItem: fail };
    expect(readPendingOrder(blocked, KEY, NOW)).toBeNull();
    expect(() => savePendingOrder(blocked, KEY, NOW)).not.toThrow();
    expect(() => clearPendingOrder(blocked, KEY)).not.toThrow();
  });
});

describe("provesNoOrder", () => {
  it.each([
    ["a validation error", apiError(422, "VALIDATION_ERROR")],
    ["a dead link", apiError(404, "RESOURCE_NOT_FOUND")],
    ["too many requests", apiError(429, "RATE_LIMITED")],
    ["changed prices", apiError(409, "CONFLICT", "Prices changed. Review the updated quote before placing your order.")],
    ["a refused coupon", apiError(409, "CONFLICT", "This coupon has ended. Remove the coupon to place your order.")],
    ["a coupon that failed", apiError(409, "CONFLICT", "Could not apply the coupon. Try again.")],
  ])("is true for %s", (_name, error) => {
    expect(provesNoOrder(error)).toBe(true);
  });

  it.each([
    ["a network failure", new TypeError("Failed to fetch")],
    ["a timeout", new DOMException("Timed out", "TimeoutError")],
    ["a server error", apiError(500, "INTERNAL_ERROR")],
    ["an unavailable server", apiError(503, "AUTH_UNAVAILABLE")],
    ["a page from a proxy", new ApiError("The server returned an unexpected response (404).", 404)],
    ["an unreadable success", new ApiError("Unexpected empty response.", 200)],
    ["an order already being submitted", apiError(409, "CONFLICT", "This order is already being submitted.")],
    ["an unknown conflict", apiError(409, "CONFLICT", "Something new")],
  ])("is false for %s", (_name, error) => {
    expect(provesNoOrder(error)).toBe(false);
  });
});
