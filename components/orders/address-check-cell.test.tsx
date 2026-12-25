import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BookingErrorCell } from "@/components/orders/address-check-cell";
import type { OrderRecord } from "@/types/api";

describe("BookingErrorCell recovery", () => {
  it("does not hide an unknown India Post outcome behind Booking…", () => {
    const markup = renderToStaticMarkup(
      <BookingErrorCell
        order={
          {
            id: "ord-recovery",
            orderNumber: "2637",
            shipment: {
              status: "RECOVERY_REQUIRED",
              last_error: "India Post booking outcome is unknown after the request was sent.",
              last_error_code: "CEPT_UNKNOWN",
              length_cm: 20,
              width_cm: 10,
              height_cm: 5,
              weight_grams: 150,
            },
          } as OrderRecord
        }
        onAction={() => undefined}
      />
    );
    expect(markup).not.toContain("Booking…");
    expect(markup).toContain("Force book");
    expect(markup).toContain("outcome is unknown");
  });

  it("keeps a fresh Direct Book on Booking… and offers retry once it has stalled", () => {
    const shipment = {
      status: "QUEUED",
      length_cm: 20,
      width_cm: 10,
      height_cm: 5,
      weight_grams: 150,
    };
    const fresh = renderToStaticMarkup(
      <BookingErrorCell
        order={{ id: "ord-live", orderNumber: "2701", shipment: { ...shipment, updated_at: new Date().toISOString() } } as OrderRecord}
        onAction={() => undefined}
      />
    );
    expect(fresh).toContain("Booking…");
    expect(fresh).not.toContain("Force retry");

    const stalled = renderToStaticMarkup(
      <BookingErrorCell
        order={
          {
            id: "ord-stale",
            orderNumber: "2702",
            shipment: { ...shipment, updated_at: new Date(Date.now() - 3 * 60 * 1000).toISOString() },
          } as OrderRecord
        }
        onAction={() => undefined}
      />
    );
    expect(stalled).not.toContain("Booking…");
    expect(stalled).toContain("Force retry");
    expect(stalled).toContain("Booking stalled");

    const parkedBarcode = renderToStaticMarkup(
      <BookingErrorCell
        order={
          {
            id: "ord-barcode",
            orderNumber: "2703",
            shipment: {
              ...shipment,
              barcode: "ET214330016IN",
              updated_at: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
            },
          } as OrderRecord
        }
        onAction={() => undefined}
      />
    );
    expect(parkedBarcode).toContain("Force book");
    expect(parkedBarcode).not.toContain("Force retry");
  });
});

describe("BookingErrorCell force retry", () => {
  it("offers Force retry and no address check for an order the old check stopped", () => {
    const markup = renderToStaticMarkup(
      <BookingErrorCell
        order={
          {
            id: "ord-1",
            orderNumber: "5679",
            shippingAddress: {
              address_validation_status: "VALIDATION_UNAVAILABLE",
              address_validation_errors: [{ message: "India Post PIN verification is temporarily unavailable." }],
            },
            shipment: {
              status: "FAILED",
              last_error: "India Post PIN verification is temporarily unavailable. Retry the address check.",
              last_error_code: "PRE_POST_TRANSIENT",
              length_cm: 18,
              width_cm: 10,
              height_cm: 10,
              weight_grams: 100,
            },
          } as OrderRecord
        }
        onAction={() => undefined}
      />
    );
    expect(markup).toContain("Force retry");
    expect(markup).toContain("Booking failed");
    expect(markup).not.toContain("Address error");
    expect(markup).not.toContain("Fix address");
  });
});
