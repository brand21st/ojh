import { selectBarcodeRangeForBooking } from "@/modules/india-post/barcode";
import { savedParcelContracts } from "@/modules/india-post/contracts";
import { isIndiaPostConnected } from "@/lib/dashboard/india-post-onboarding";
import { indiaPostServiceLabel } from "@/types/domain";
import type { IndiaPostConfig } from "@/types/api";

export type IndiaPostMissingSetup = {
  items: Array<{ key: string; label: string }>;
  /** At least one service can still book, so only some parcels are stopped. */
  canBookSome: boolean;
};

/** What booking needs and the seller has not saved. Null when nothing is missing or India Post is not connected. */
export function indiaPostMissingSetup(config?: IndiaPostConfig | null): IndiaPostMissingSetup | null {
  if (!config || !isIndiaPostConnected(config.status)) return null;
  const items: IndiaPostMissingSetup["items"] = [];
  const contracts = savedParcelContracts(config);
  const ranges = (config.barcodeRanges ?? []).map((range) => ({
    prefix: range.prefix,
    service_code: range.serviceCode ?? null,
    next_number: range.nextNumber,
    end_number: range.endNumber,
  }));

  if (contracts.length === 0) {
    items.push({ key: "contract", label: "Add a service contract" });
    if (ranges.length === 0) items.push({ key: "barcode", label: "Add a barcode range" });
  }

  let servicesWithBarcodes = 0;
  for (const { serviceCode } of contracts) {
    const { range, exhausted } = selectBarcodeRangeForBooking(ranges, { serviceCode });
    if (range && !exhausted) {
      servicesWithBarcodes += 1;
      continue;
    }
    const service = indiaPostServiceLabel(serviceCode);
    items.push({
      key: `barcode:${serviceCode}`,
      label: range ? `Add a new barcode range for ${service} (used up)` : `Add a barcode range for ${service}`,
    });
  }

  // COD parcels take the COD range once one is saved, so a used-up one stops them.
  const cod = selectBarcodeRangeForBooking(ranges, { serviceCode: contracts[0]?.serviceCode ?? "", paymentMode: "COD" });
  if (cod.codSeriesRequired && cod.exhausted) {
    items.push({ key: "barcode:cod", label: "Add a new COD barcode range (used up)" });
  }

  const hasOffice = Boolean(config.pickupDropoffOfficeId?.trim()) || config.pickupAddressHasOffice === true;
  if (!hasOffice) items.push({ key: "office", label: "Choose your drop-off office" });

  return items.length ? { items, canBookSome: hasOffice && servicesWithBarcodes > 0 } : null;
}
