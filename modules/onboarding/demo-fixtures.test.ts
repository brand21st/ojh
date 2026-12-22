import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEMO_ORDERS, demoReducer, initialDemoState, simulateBooking } from "@/modules/onboarding/demo-fixtures";

describe("demo fixtures", () => {
  it("are clearly fake", () => {
    expect(DEMO_ORDERS.length).toBe(5);
    for (const order of DEMO_ORDERS) {
      expect(order.orderNumber.startsWith("DEMO-")).toBe(true);
      expect(order.phone).toMatch(/^\+91 00000 0000\d$/);
    }
  });

  it("simulated barcodes can never look like a real India Post article number", () => {
    for (const order of DEMO_ORDERS) {
      const result = simulateBooking(order);
      expect(result.barcode).toMatch(/^DEMO\d{9}IN$/);
      expect(result.status).toBe("BOOKED");
    }
    expect(simulateBooking(DEMO_ORDERS[0]).barcode).toBe(simulateBooking(DEMO_ORDERS[0]).barcode);
  });

  it("walks book → label in memory", () => {
    let state = initialDemoState();
    state = demoReducer(state, { type: "book", orderId: DEMO_ORDERS[0].id });
    expect(state.booked[DEMO_ORDERS[0].id]?.barcode).toMatch(/^DEMO/);
    state = demoReducer(state, { type: "label", orderId: DEMO_ORDERS[0].id });
    expect(state.labelled).toContain(DEMO_ORDERS[0].id);
    // Printing a label for an unbooked order is a no-op.
    const again = demoReducer(state, { type: "label", orderId: DEMO_ORDERS[1].id });
    expect(again.labelled).not.toContain(DEMO_ORDERS[1].id);
  });
});

describe("demo isolation", () => {
  const root = process.cwd();
  const files = [
    "components/onboarding/demo-sandbox.tsx",
    "app/(site)/onboarding/demo/page.tsx",
    "modules/onboarding/demo-fixtures.ts",
  ];

  it("demo code never calls the API or fetch", () => {
    for (const file of files) {
      const source = readFileSync(path.join(root, file), "utf8");
      expect(source, file).not.toMatch(/@\/lib\/hooks\/use-api/);
      expect(source, file).not.toMatch(/\bfetch\(/);
      expect(source, file).not.toMatch(/trackOnboarding\(\s*["']onboarding_(?!demo_started)/);
      expect(source, file).not.toMatch(/posthog/i);
    }
  });
});
