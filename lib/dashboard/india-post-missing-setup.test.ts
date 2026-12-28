import { describe, expect, it } from "vitest";
import { indiaPostMissingSetup } from "@/lib/dashboard/india-post-missing-setup";
import { indiaPostServiceLabel } from "@/types/domain";
import type { IndiaPostConfig } from "@/types/api";

const SP = { serviceCode: "SP_INLAND_PARCEL", contractId: "40000001", isActive: true };
const BP = { serviceCode: "BUSINESS_PARCEL", contractId: "40000002", isActive: true };
const range = (serviceCode: string | null, prefix = "EL", nextNumber = 1) => ({
  prefix,
  serviceCode,
  startNumber: 1,
  nextNumber,
  endNumber: 100,
});
const USED_UP = 101;

function config(patch: Partial<IndiaPostConfig> = {}): IndiaPostConfig {
  return {
    status: "CONNECTED",
    contracts: [SP],
    barcodeRanges: [range("SP_INLAND_PARCEL")],
    pickupDropoffOfficeId: "12345",
    ...patch,
  } as IndiaPostConfig;
}
const labels = (patch: Partial<IndiaPostConfig>) => indiaPostMissingSetup(config(patch))?.items.map((item) => item.label);

describe("indiaPostMissingSetup", () => {
  it("shows nothing when setup is complete, still loading, or India Post is not connected", () => {
    expect(indiaPostMissingSetup(config())).toBeNull();
    expect(indiaPostMissingSetup(undefined)).toBeNull();
    expect(indiaPostMissingSetup(config({ status: "NOT_CONNECTED", contracts: [], barcodeRanges: [] }))).toBeNull();
  });

  it("lists everything for a seller who has only logged in", () => {
    expect(
      indiaPostMissingSetup(config({ contracts: [], barcodeRanges: [], pickupDropoffOfficeId: undefined }))
    ).toEqual({
      items: [
        { key: "contract", label: "Add a service contract" },
        { key: "barcode", label: "Add a barcode range" },
        { key: "office", label: "Choose your drop-off office" },
      ],
      canBookSome: false,
    });
  });

  it("asks only for the contract when a barcode range is already saved", () => {
    expect(labels({ contracts: [] })).toEqual(["Add a service contract"]);
  });

  it("names the service without a barcode range while the other can still book", () => {
    expect(indiaPostMissingSetup(config({ contracts: [SP, BP] }))).toEqual({
      items: [{ key: "barcode:BUSINESS_PARCEL", label: `Add a barcode range for ${indiaPostServiceLabel(BP.serviceCode)}` }],
      canBookSome: true,
    });
  });

  it("says when a range is used up", () => {
    expect(indiaPostMissingSetup(config({ barcodeRanges: [range("SP_INLAND_PARCEL", "EL", USED_UP)] }))).toEqual({
      items: [{ key: "barcode:SP_INLAND_PARCEL", label: `Add a new barcode range for ${indiaPostServiceLabel(SP.serviceCode)} (used up)` }],
      canBookSome: false,
    });
  });

  it("lists the COD range only once it is saved and used up", () => {
    expect(labels({ barcodeRanges: [range("SP_INLAND_PARCEL"), range("COD_EZ", "EZ")] })).toBeUndefined();
    expect(indiaPostMissingSetup(config({ barcodeRanges: [range("SP_INLAND_PARCEL"), range("COD_EZ", "EZ", USED_UP)] }))).toEqual({
      items: [{ key: "barcode:cod", label: "Add a new COD barcode range (used up)" }],
      canBookSome: true,
    });
  });

  it("accepts the office on the pickup address, but not a pickup office alone", () => {
    expect(labels({ pickupDropoffOfficeId: "", pickupAddressHasOffice: true })).toBeUndefined();
    expect(indiaPostMissingSetup(config({ pickupDropoffOfficeId: " ", pickupAddressHasOffice: false }))).toEqual({
      items: [{ key: "office", label: "Choose your drop-off office" }],
      canBookSome: false,
    });
  });
});
