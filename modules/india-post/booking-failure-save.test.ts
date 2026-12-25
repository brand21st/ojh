import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveBookingFailureOnShipments } from "@/modules/india-post/booking-failure-state";

const { publishBookingFailed } = vi.hoisted(() => ({ publishBookingFailed: vi.fn() }));
vi.mock("@/modules/webhooks/publish", () => ({ publishBookingFailed }));

type Row = Record<string, unknown>;
let shipments: Row[];

const db = {
  from() {
    let patch: Row = {};
    const filters: Array<(row: Row) => boolean> = [];
    const query: Record<string, unknown> = {
      update: (value: Row) => ((patch = value), query),
      select: () => query,
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
      is: (column: string, value: unknown) => (filters.push((row) => (row[column] ?? null) === value), query),
      in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), query),
      then: (resolve: (value: unknown) => unknown) => {
        const found = shipments.filter((row) => filters.every((match) => match(row)));
        found.forEach((row) => Object.assign(row, patch));
        return Promise.resolve({ data: found.map((row) => ({ ...row })), error: null }).then(resolve);
      },
    };
    return query;
  },
} as never;

const message = "India Post PIN verification is temporarily unavailable. Retry the address check.";
const classified = { retryable: true, code: "PRE_POST_TRANSIENT", message };
const row = (id: string, patch: Row = {}): Row => ({
  id,
  organization_id: "org-1",
  booked_at: null,
  status: "FAILED",
  last_error: message,
  last_error_code: "PRE_POST_TRANSIENT",
  ...patch,
});
const save = (ids: string[], retryable = true) =>
  saveBookingFailureOnShipments(db, { organizationId: "org-1", shipmentIds: ids, classified, retryable });

describe("saving a failed booking job on its shipments", () => {
  beforeEach(() => {
    shipments = [];
    publishBookingFailed.mockReset();
  });

  it("shows Queued while a retry is scheduled, even if the booking run already wrote Failed", async () => {
    shipments = [row("ship-1")];
    await save(["ship-1"]);
    expect(shipments[0]).toMatchObject({ status: "QUEUED", last_error: message, last_error_code: "PRE_POST_TRANSIENT" });
  });

  it("shows Failed once the retries run out", async () => {
    shipments = [row("ship-1", { status: "QUEUED" }), row("ship-2")];
    await save(["ship-1", "ship-2"], false);
    expect(shipments.map((item) => item.status)).toEqual(["FAILED", "FAILED"]);
  });

  it("keeps a real failure in the same batch as it is", async () => {
    const invalid = { last_error: "COD amount must be greater than 0.", last_error_code: "VALIDATION_ERROR" };
    shipments = [row("ship-1"), row("ship-2", invalid)];
    await save(["ship-1", "ship-2"]);
    expect(shipments[0].status).toBe("QUEUED");
    expect(shipments[1]).toMatchObject({ status: "FAILED", ...invalid });
  });

  it("does not touch booked, cancelled, review or other shipments", async () => {
    shipments = [
      row("booked", { booked_at: "2026-12-25T05:00:00.000Z" }),
      row("cancelled", { status: "CANCELLED" }),
      row("review", { status: "RECOVERY_REQUIRED" }),
      row("other-org", { organization_id: "org-2" }),
      row("not-in-job"),
    ];
    const before = structuredClone(shipments);
    await save(["booked", "cancelled", "review", "other-org"]);
    expect(shipments).toEqual(before);
  });
});

describe("booking failed webhook when a job ends", () => {
  beforeEach(() => {
    publishBookingFailed.mockReset();
  });
  const sentFor = () => publishBookingFailed.mock.calls.map((call) => call[1].shipmentId);

  it("is not sent while a retry is scheduled", async () => {
    shipments = [row("ship-1"), row("ship-2", { status: "QUEUED", last_error_code: null })];
    await save(["ship-1", "ship-2"]);
    expect(sentFor()).toEqual([]);
  });

  it("is sent once per shipment when the retries run out", async () => {
    shipments = [row("ship-1", { order_id: "ord-1" }), row("ship-2", { status: "QUEUED", last_error_code: null })];
    await save(["ship-1", "ship-2"], false);
    expect(sentFor()).toEqual(["ship-1", "ship-2"]);
    expect(publishBookingFailed.mock.calls[0]?.[1]).toEqual({
      organizationId: "org-1",
      shipmentId: "ship-1",
      orderId: "ord-1",
      errorCode: "PRE_POST_TRANSIENT",
    });
  });

  it("is not repeated for a failure the booking run already reported", async () => {
    shipments = [row("ship-1", { last_error_code: "INDIA_POST_VALIDATION" })];
    await save(["ship-1"], false);
    expect(sentFor()).toEqual([]);
  });

  it("is sent when the plan limit stopped the booking, which the booking run never reports", async () => {
    shipments = [row("ship-1", { last_error_code: "BILLING_LIMIT" })];
    await save(["ship-1"], false);
    expect(sentFor()).toEqual(["ship-1"]);
  });

  it("is not sent for booked or review shipments, or when the outcome is unknown", async () => {
    shipments = [row("booked", { status: "BOOKED", booked_at: "2026-12-25T05:00:00.000Z" }), row("review", { status: "RECOVERY_REQUIRED" })];
    await save(["booked", "review"], false);
    shipments = [row("ship-1", { status: "BOOKING", last_error_code: null })];
    await saveBookingFailureOnShipments(db, {
      organizationId: "org-1",
      shipmentIds: ["ship-1"],
      classified: { retryable: true, code: "ETIMEDOUT", message: "timeout" },
      retryable: false,
    });
    expect(shipments[0].status).toBe("RECOVERY_REQUIRED");
    expect(sentFor()).toEqual([]);
  });

  it("does not lose the saved failure when the webhook cannot be recorded", async () => {
    publishBookingFailed.mockRejectedValue(new Error("outbox down"));
    shipments = [row("ship-1")];
    await save(["ship-1"], false);
    expect(shipments[0].status).toBe("FAILED");
  });
});
