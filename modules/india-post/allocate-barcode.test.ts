import { describe, expect, it } from "vitest";
import { allocateNextBarcode } from "@/modules/india-post/allocate-barcode";

const input = { organizationId: "org-1", serviceCode: "SP_INLAND_PARCEL" };
const timeout = { code: "57014", message: "canceling statement due to statement timeout" };

function stub(results: Array<{ data: unknown; error: unknown }>, rpc = { data: null, error: null } as { data: unknown; error: unknown }) {
  return {
    rpc: async () => rpc,
    from() {
      const query: Record<string, unknown> = {};
      const self = () => query;
      const next = () => Promise.resolve(results.length > 1 ? results.shift()! : results[0]);
      Object.assign(query, { select: self, eq: self, or: self, update: self, maybeSingle: next });
      query.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => next().then(resolve, reject);
      return query;
    },
  } as never;
}

const range = {
  id: "range-1", prefix: "EY", suffix: "IN", start_number: 1000, end_number: 2000, next_number: 1500,
  service_code: null, is_active: true, created_at: "2026-01-01T00:00:00.000Z",
};

describe("allocateNextBarcode failure codes", () => {
  it("keeps INVALID_BARCODE for a series the merchant must fix", async () => {
    await expect(allocateNextBarcode(stub([{ data: [], error: null }]), input)).rejects.toMatchObject({ code: "INVALID_BARCODE" });
  });

  it("marks a database timeout while reading the series as transient", async () => {
    await expect(allocateNextBarcode(stub([{ data: null, error: timeout }]), input)).rejects.toMatchObject({ code: "PRE_POST_TRANSIENT" });
  });

  it("does not report a removed series when the re-read timed out", async () => {
    await expect(
      allocateNextBarcode(stub([{ data: [range], error: null }, { data: null, error: timeout }], { data: null, error: timeout }), input)
    ).rejects.toMatchObject({ code: "PRE_POST_TRANSIENT" });
  });
});
