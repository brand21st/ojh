import { expect, it } from "vitest";
import { customerSummary, scrubText } from "@/modules/ai-connect/privacy";

it("scrubs phones and emails but keeps tracking and PIN numbers", () => {
  expect(scrubText("Call 98765 43210 or +91-9876543210, a.b@x.in, CK123456789IN, 682001"))
    .toBe("Call [hidden] or [hidden], [hidden], CK123456789IN, 682001");
});

it.each([
  ["919876543210", "[hidden]"], ["09876543210", "[hidden]"], ["(+91) 98765-43210", "([hidden]"], ["0484-2345678", "[hidden]"],
  ["ph:9876543210.", "ph:[hidden]."], ["2026-12-25 10:30", "2026-12-25 10:30"], ["Rs 1,250.00 for 500 g", "Rs 1,250.00 for 500 g"],
])("reads %s as %s", (input, output) => {
  if (output.startsWith("([")) expect(scrubText(input)).not.toMatch(/\d{5}/);
  else expect(scrubText(input)).toBe(output);
});

it("hides the address lines it is given, whatever their case", () => {
  expect(scrubText("Address 12 BEACH ROAD, Fort is too long", 300, ["12 Beach Road", "Fort", "", null, "to"]))
    .toBe("Address [hidden], [hidden] is too long");
});

it("trims, shortens and drops empty text", () => {
  expect(scrubText("  a  ")).toBe("a");
  expect(scrubText("x".repeat(400))).toBe(`${"x".repeat(300)}...`);
  for (const value of [null, undefined, "", "  ", 5, {}]) expect(scrubText(value)).toBeNull();
});

it("gives only name, city, state and PIN code", () => {
  const order = {
    customers: { name: "Asha 9876543210", phone: "9876543210", email: "asha@example.com" },
    shipping_address: { name: "Asha R", phone: "9876543210", line1: "12 Beach Road", city: "Kochi", state: "Kerala", pincode: "682001" },
  };
  expect(customerSummary(order)).toEqual({ name: "Asha [hidden]", city: "Kochi", state: "Kerala", pincode: "682001" });
  expect(customerSummary({ ...order, customers: null }).name).toBe("Asha R");
  expect(customerSummary({})).toEqual({ name: null, city: null, state: null, pincode: null });
});

it.each([
  "98765  43210", "98765 - 43210", "98765.43210", "98765/43210", "(98765)43210", "+91 (98765) 43210", "Mob9876543210", "Ravi9876543210",
  "9876543210Ravi", "00919876543210", "044 2345 6789", "0484-234 5678", "(0484) 2345678", "+91 484 2345678", "९८७६५४३२१०", "൯൮൭൬൫ ൪൩൨൧൦",
  "９８７６５４３２１０", "98765\u200b43210", "98765\u00a043210", "9876543210/9876543211", "98765432109876543211",
])("hides the phone number in %s", (input) => {
  expect(scrubText(`x ${input} y`)!.replace("[hidden]", "").normalize("NFKC")).not.toMatch(/\p{Nd}{2}/u);
});

it.each(["CK123456789IN", "ck123456789in delivered", "682001", "Kochi 682001 on 2026-12-25", "2026-12-25T10:30:00+05:30", "Order 1099, 2 of 3", "Size 10.5 x 12"])(
  "keeps %s",
  (input) => expect(scrubText(input)).toBe(input)
);
