import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError, logInfo } from "@/lib/logger";
import { extractIndiaMobileDigits } from "@/lib/phone/india-whatsapp";
import {
  lookupIndiaPostPincodeDirectory,
  type DirectoryOfficeSearch,
} from "@/lib/india-post/pincode-directory";
import { wrapIndiaPostAddressLines } from "@/modules/india-post/address-lines";
import {
  classifyStoredShippingAddress,
  validationPatchFromClassification,
  type AddressIssue,
  type AddressValidationStatus,
  type StoredShippingFields,
} from "@/modules/shopify/shipping-contact";

const HOUSE_TOKEN = /(house|flat|door|building|villa|apartment|\bapt\b|ward|plot|floor|room|വീട്|ഫ്ലാറ്റ്|வீடு|मकान|फ्लैट)/i;
const PREMISE_TOKEN =
  /(house|flat|door|building|villa|apartment|\bapt\b|ward|plot|floor|room|block|wing|tower|phase|sector|shop|unit|basement|gala|\bg\d+[a-z]?\b|\bf\d+[a-z]?\b|വീട്|ഫ്ലാറ്റ്|வீடு|मकान|फ्लैट)/i;
const LOCALITY_TOKEN =
  /\b(nagar|layout|colony|enclave|vihar|puram|pally|palli|street|road|\brd\b|town|village|gram|ganj|bagh|market|bazaar|chowk|cross|extension|extn|society|residency|kunj|peta|palya)\b/i;
const LANDMARK_TOKEN = /^(near|opp\.?|opposite|behind|beside|next to|landmark|adjacent|close to|nr\.?)\b/i;
const UNIT_CODE = /^(?:[a-z]\d{1,4}[a-z]?|\d{1,3}[a-z])$/i;
function collapse(value?: string | null) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function addressValidationFingerprint(address: StoredShippingFields) {
  const phone = extractIndiaMobileDigits(address.phone) ?? collapse(address.phone);
  const parts = [
    address.name,
    phone,
    address.line1,
    address.line2,
    address.line3,
    address.city,
    address.state,
    address.pincode,
    address.country || "IN",
  ].map((value) => collapse(value).toLocaleLowerCase());
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

export function isIndiaPostAddressError(message: string) {
  return /\b(address|pincode|pin code|addressee|locality)\b/i.test(message) || /receiver (city|state|pin)/i.test(message);
}

function splitFragments(value: string) {
  return value
    .replace(/,(?=\S)/g, ", ")
    .replace(/[,;]{2,}/g, ",")
    .replace(/\s+/g, " ")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function fragmentKind(part: string): "premise" | "landmark" | "locality" | "other" {
  if (LANDMARK_TOKEN.test(part)) return "landmark";
  if (HOUSE_TOKEN.test(part) || PREMISE_TOKEN.test(part) || UNIT_CODE.test(part.replace(/\s/g, ""))) return "premise";
  if (LOCALITY_TOKEN.test(part)) return "locality";
  return "other";
}

function laterLinesHavePremise(address: StoredShippingFields) {
  return splitFragments([address.line2, address.line3].map(collapse).filter(Boolean).join(", ")).some(
    (part) => fragmentKind(part) === "premise"
  );
}

function tokensOf(value: string) {
  return value
    .split(/[^\p{L}\p{N}]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function streetLines(address: Pick<StoredShippingFields, "line1" | "line2" | "line3">) {
  return [collapse(address.line1), collapse(address.line2), collapse(address.line3)];
}

/** Reorder street fragments so premises book on line 1 and localities on later lines. */
export function packAddressForIndiaPostBooking(address: StoredShippingFields) {
  const original = streetLines(address);
  const parts = splitFragments(original.filter(Boolean).join(", "));
  if (parts.length < 2) return null;
  const groups: Record<"premise" | "other" | "locality" | "landmark", string[]> = {
    premise: [],
    other: [],
    locality: [],
    landmark: [],
  };
  const kinds = parts.map(fragmentKind);
  for (let index = 0; index < parts.length; index += 1) groups[kinds[index]].push(parts[index]);
  if (!groups.premise.length) return null;
  let seenPlace = false;
  let premiseAfterPlace = false;
  for (const kind of kinds) {
    if (kind === "locality" || kind === "landmark") seenPlace = true;
    if (kind === "premise" && seenPlace) premiseAfterPlace = true;
  }
  const messyComma = /,(?=\S)/.test([address.line1, address.line2, address.line3].filter(Boolean).join(","));
  if (!premiseAfterPlace && !messyComma && !laterLinesHavePremise(address)) return null;
  const packed = [...groups.premise, ...groups.other, ...groups.locality, ...groups.landmark];
  if (packed.length !== parts.length) return null;
  const wrapped = wrapIndiaPostAddressLines(
    [...groups.premise, ...groups.other].join(", "),
    groups.locality.join(", "),
    groups.landmark.join(", ")
  );
  const next = [wrapped.line1, wrapped.line2 ?? "", wrapped.line3 ?? ""];
  if (next.every((line, index) => collapse(line) === original[index])) return null;
  const blob = next.join(" ").toLocaleLowerCase();
  if (tokensOf(original.join(" ")).some((token) => !blob.includes(token.toLocaleLowerCase()))) return null;
  return { line1: next[0], line2: next[1], line3: next[2] };
}

function workingAddress(address: StoredShippingFields, packed?: { line1: string; line2: string; line3: string } | null) {
  if (!packed) return address;
  return { ...address, line1: packed.line1, line2: packed.line2, line3: packed.line3 };
}

/** Safe cleanup only: whitespace, empty commas, and repeated words already present. */
export function formattingSuggestion(address: StoredShippingFields) {
  const original = [address.line1, address.line2, address.line3].map(collapse);
  const raw = original.filter(Boolean).join(", ");
  const messy = /[,;]{2,}|[ \t]{2,}/.test([address.line1, address.line2, address.line3].join(","));
  const parts = splitFragments(raw);
  const seen = new Set<string>();
  const kept: string[] = [];
  let removed = false;
  for (const part of parts) {
    const words: string[] = [];
    const wordSeen = new Set<string>();
    for (const word of part.split(" ")) {
      const key = word.toLocaleLowerCase();
      if (!key) continue;
      if (wordSeen.has(key)) {
        removed = true;
        continue;
      }
      wordSeen.add(key);
      words.push(word);
    }
    const next = words.join(" ");
    const key = next.toLocaleLowerCase();
    if (!key || seen.has(key)) {
      removed = true;
      continue;
    }
    seen.add(key);
    kept.push(next);
  }
  if (!removed && !messy) return null;
  const wrapped = wrapIndiaPostAddressLines(kept.join(", "));
  const next = [wrapped.line1, wrapped.line2 ?? "", wrapped.line3 ?? ""];
  if (next.every((line, index) => collapse(line) === original[index])) return null;
  return {
    line1: wrapped.line1,
    line2: wrapped.line2 ?? "",
    line3: wrapped.line3 ?? "",
    reasons: [
      removed ? "Repeated locality or address line removed." : "",
      messy ? "Extra commas or spaces removed." : "",
    ].filter(Boolean),
  };
}

/** Local tidy-up of the street lines. It never contacts India Post and never blocks a booking. */
export function assessPrebookingAddress(address: StoredShippingFields) {
  const packed = packAddressForIndiaPostBooking(address);
  let current = workingAddress(address, packed);
  let autoCorrected = Boolean(packed);
  const formatting = formattingSuggestion(current);
  if (formatting) {
    current = { ...current, line1: formatting.line1, line2: formatting.line2, line3: formatting.line3 };
    autoCorrected = true;
  }
  const fitted = wrapIndiaPostAddressLines(current.line1, current.line2, current.line3, current.city);
  if (
    fitted.line1 !== collapse(current.line1) ||
    (fitted.line2 ?? "") !== collapse(current.line2) ||
    (fitted.line3 ?? "") !== collapse(current.line3)
  ) {
    current = { ...current, line1: fitted.line1, line2: fitted.line2 ?? "", line3: fitted.line3 ?? "" };
    autoCorrected = true;
  }
  const classified = classifyStoredShippingAddress(current);
  return {
    status: classified.status,
    issues: classified.issues,
    fingerprint: addressValidationFingerprint(current),
    address: current,
    autoCorrected,
  };
}

/** Tidies the stored street lines and saves them. Used when a store order is imported. */
export async function refreshAddressPrebooking(
  supabase: SupabaseClient,
  input: {
    organizationId: string;
    address: StoredShippingFields;
    searchPostOffices?: DirectoryOfficeSearch;
  }
) {
  const assessed = assessPrebookingAddress(input.address);
  let status: AddressValidationStatus = assessed.status;
  const issues: AddressIssue[] = [...assessed.issues];
  const pin = collapse(assessed.address.pincode);
  if (status !== "INVALID" && /^[1-9][0-9]{5}$/.test(pin)) {
    const lookup = await lookupIndiaPostPincodeDirectory(pin, {
      searchPostOffices: input.searchPostOffices,
    });
    if (lookup.status === "unavailable") {
      status = "VALIDATION_UNAVAILABLE";
      issues.push({
        code: "pin_unavailable",
        field: "pincode",
        message: "India Post PIN verification is temporarily unavailable. Retry the address check.",
        blocking: true,
      });
    } else if (lookup.status !== "verified") {
      status = "INVALID";
      issues.push({
        code: "pin_not_found",
        field: "pincode",
        message: "PIN code was not found by India Post.",
        blocking: true,
      });
    }
  }
  const linesChanged =
    collapse(assessed.address.line1) !== collapse(input.address.line1) ||
    collapse(assessed.address.line2) !== collapse(input.address.line2) ||
    collapse(assessed.address.line3) !== collapse(input.address.line3);
  const patch = {
    ...validationPatchFromClassification({ status, issues }, "prebooking"),
    address_validation_fingerprint: assessed.fingerprint,
    ...(linesChanged
      ? {
          line1: assessed.address.line1,
          line2: assessed.address.line2 || null,
          line3: assessed.address.line3 || null,
        }
      : {}),
  };
  logInfo("prebooking.address_checked", {
    organizationId: input.organizationId,
    addressId: input.address.id ?? null,
    status,
    issueCodes: issues.map((issue) => issue.code),
  });
  if (input.address.id) {
    const { error } = await supabase
      .from("addresses")
      .update(patch)
      .eq("id", input.address.id)
      .eq("organization_id", input.organizationId);
    // The saved result is only a cache. A failed write (schema drift, brief outage) must not
    // block booking when the check itself just ran.
    if (error) {
      logError("prebooking.address_cache_write_failed", {
        organizationId: input.organizationId,
        addressId: input.address.id,
        code: error.code ?? null,
        message: error.message,
      });
    }
  }
  return {
    ...input.address,
    ...patch,
    address_validation_errors: issues,
    autoCorrected: assessed.autoCorrected,
  };
}

export async function recordProviderAddressRejection(
  supabase: SupabaseClient,
  organizationId: string,
  addressId: string,
  message: string
) {
  const issue: AddressIssue = {
    code: "provider_address",
    field: "address",
    message,
    blocking: true,
  };
  const { error } = await supabase
    .from("addresses")
    .update({
      address_validation_status: "INVALID",
      address_review_required: true,
      address_validation_fingerprint: null,
      address_validation_errors: [issue],
      address_normalization_source: "india_post",
      address_normalized_at: new Date().toISOString(),
    })
    .eq("id", addressId)
    .eq("organization_id", organizationId);
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, error.message);
}
