import { expect, it } from "vitest";
import { orderDeliveryLines } from "@/modules/orders/delivery-lines";

const order = (shipping: number | string | null, delivery?: unknown) => ({ shipping_amount: shipping, metadata: delivery === undefined ? null : { storefront: { delivery } } });

it.each([
  ["a store order's charge and fee", order("100.00", { charge: 60, codFee: 40, total: 100 }), [{ label: "Delivery", amount: 60 }, { label: "COD fee", amount: 40 }]],
  ["only the fee when delivery was free", order(40, { charge: 0, codFee: 40, total: 40 }), [{ label: "COD fee", amount: 40 }]],
  ["one line without a saved split", order(75), [{ label: "Delivery", amount: 75 }]],
  ["one line when the split no longer matches", order(120, { charge: 60, codFee: 40 }), [{ label: "Delivery", amount: 120 }]],
  ["one line when the split is broken", order(75, { charge: "x" }), [{ label: "Delivery", amount: 75 }]],
  ["nothing without a charge", order(0), []],
  ["nothing when the amount is missing", order(null), []],
])("shows %s", (_name, input, lines) => {
  expect(orderDeliveryLines(input)).toEqual(lines);
});
