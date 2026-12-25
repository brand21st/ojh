import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { orderVisibleStatus, StatusBadge } from "@/components/dashboard/status-badge";

describe("StatusBadge", () => {
  it("shows store orders as Online store with an icon", () => {
    const html = renderToStaticMarkup(createElement(StatusBadge, { value: "STORE" }));
    expect(html).toContain("<svg");
    expect(html).toContain("Online store");
    expect(html).not.toContain("WhatsApp");
  });
});

describe("orderVisibleStatus", () => {
  it("shows Failed when booking failed while the order is still Processing", () => {
    expect(orderVisibleStatus({ status: "PROCESSING", shipment: { status: "FAILED" } })).toBe("FAILED");
  });

  it("keeps Processing while the shipment is still booking", () => {
    expect(orderVisibleStatus({ status: "PROCESSING", shipment: { status: "BOOKING" } })).toBe("PROCESSING");
    expect(orderVisibleStatus({ status: "PROCESSING", shipment: { status: "QUEUED" } })).toBe("PROCESSING");
    expect(orderVisibleStatus({ status: "PROCESSING", shipment: { status: "VALIDATING" } })).toBe("PROCESSING");
    expect(orderVisibleStatus({ status: "PROCESSING", shipment: { status: "RECOVERY_REQUIRED" } })).toBe(
      "PROCESSING"
    );
  });

  it("leaves other order statuses unchanged", () => {
    expect(orderVisibleStatus({ status: "READY", shipment: { status: "FAILED" } })).toBe("READY");
    expect(orderVisibleStatus({ status: "BOOKED" })).toBe("BOOKED");
  });
});
