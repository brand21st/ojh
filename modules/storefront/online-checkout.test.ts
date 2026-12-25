import { describe, expect, it } from "vitest";
import { onlinePaymentFields, paymentReturnUrl } from "@/modules/storefront/online-checkout";

const page = "https://shop.postbus.in/products/red-shirt";

describe("paymentReturnUrl", () => {
  it("drops a long query string and the hash", () => {
    expect(paymentReturnUrl(`${page}?fbclid=${"x".repeat(900)}&utm_source=ad#reviews`)).toBe(page);
  });

  it("keeps the port and path", () => {
    expect(paymentReturnUrl("http://localhost:3000/store/demo?q=1")).toBe("http://localhost:3000/store/demo");
  });
});

describe("onlinePaymentFields", () => {
  it("asks for online payment only when something is due now", () => {
    expect(onlinePaymentFields(true, 499, `${page}?a=1`)).toEqual({ payOnline: true, returnUrl: page });
    expect(onlinePaymentFields(true, 0, page)).toEqual({});
    expect(onlinePaymentFields(true, undefined, page)).toEqual({});
  });

  it("never asks for it on a store without a gateway", () => {
    expect(onlinePaymentFields(false, 499, page)).toEqual({});
  });
});
