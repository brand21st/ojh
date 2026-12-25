import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  addressValidationFingerprint,
  assessPrebookingAddress,
  formattingSuggestion,
  isIndiaPostAddressError,
  packAddressForIndiaPostBooking,
  refreshAddressPrebooking,
} from "@/modules/orders/prebooking-validation";
import type { StoredShippingFields } from "@/modules/shopify/shipping-contact";

function address(overrides: Partial<StoredShippingFields> = {}): StoredShippingFields {
  return {
    id: "addr-1",
    name: "Rahul Kumar",
    phone: "9876543210",
    original_phone: "9876543210",
    phone_source: "shipping",
    line1: "House 22, Main Road",
    line2: "",
    line3: "",
    city: "Kalpetta",
    state: "Kerala",
    pincode: "673121",
    country: "IN",
    ...overrides,
  };
}

function database(error: { code: string; message: string } | null = null) {
  const updates: Array<Record<string, unknown>> = [];
  const query = {
    update(values: Record<string, unknown>) {
      updates.push(values);
      return query;
    },
    eq: () => query,
    then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error }).then(resolve),
  };
  return { supabase: { from: () => query } as unknown as SupabaseClient, updates };
}

describe("street line tidy-up", () => {
  it("packs floor and unit details onto line 1 for booking", () => {
    const result = assessPrebookingAddress(
      address({
        line1: "Plot No-13/14P, Vaishnavi West Block, Mithila Nagar",
        line2: "Pragathi Nagar, First Floor,G3",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500090",
      })
    );
    expect(result.status).toBe("READY");
    expect(result.autoCorrected).toBe(true);
    expect(result.address.line1).toMatch(/Plot No-13\/14P/i);
    expect(result.address.line1).toMatch(/First Floor/i);
    expect(result.address.line1).toMatch(/G3/i);
    expect(result.address.line2).toMatch(/Mithila Nagar/i);
    expect(result.address.line2).toMatch(/Pragathi Nagar/i);
    expect(result.address.pincode).toBe("500090");
  });

  it("lengthens a 2-character address line before booking", () => {
    const result = assessPrebookingAddress(
      address({ line1: "12", line2: "Green Park Road" })
    );
    expect(result.status).toBe("READY");
    expect(result.autoCorrected).toBe(true);
    expect(result.address.line1.length).toBeGreaterThanOrEqual(3);
    expect(result.address.line1).toMatch(/^12\b/);
    expect(`${result.address.line1} ${result.address.line2}`).toContain("Green Park Road");
  });

  it("does not pack a simple house-and-street address", () => {
    expect(packAddressForIndiaPostBooking(address())).toBeNull();
  });

  it("books a repeated locality after removing the duplicate", () => {
    const result = assessPrebookingAddress(
      address({ line1: "House 22, Main Road, Main Road, Kalpetta" })
    );
    expect(result.status).toBe("READY");
    expect(result.autoCorrected).toBe(true);
    expect(result.address.line1.match(/Main Road/g)).toHaveLength(1);
    expect(result.issues.some((issue) => issue.code === "address_formatting")).toBe(false);
  });

  it("suggests a cleanup for duplicate words without dropping the house number", () => {
    const suggestion = formattingSuggestion(address({ line1: "House 22, , Main Road, Main Road, Kalpetta, , Wayanad" }));
    expect(suggestion?.line1).toContain("House 22");
    expect(suggestion?.line1).toContain("Main Road");
    expect(suggestion?.line1?.match(/Main Road/g)).toHaveLength(1);
    expect(suggestion?.line1).not.toMatch(/,\s*,/);
  });

  it("keeps Malayalam characters in a formatting suggestion", () => {
    const suggestion = formattingSuggestion(address({ line1: "വീട് 22, വീട് 22, മെയിൻ റോഡ്" }));
    expect(suggestion?.line1).toContain("വീട് 22");
    expect(suggestion?.line1).toContain("മെയിൻ റോഡ്");
  });

  it("saves tidied lines and leaves the city and PIN as the customer typed them", async () => {
    const { supabase, updates } = database();
    const next = await refreshAddressPrebooking(supabase, {
      organizationId: "org-1",
      address: address({ line1: "House 22, Main Road, Main Road" }),
    });
    expect(next.line1).toBe("House 22, Main Road");
    expect(updates[0]).toMatchObject({ line1: "House 22, Main Road" });
    expect(updates[0]).not.toHaveProperty("city");
    expect(updates[0]).not.toHaveProperty("pincode");
    expect(next.address_validation_fingerprint).toBe(addressValidationFingerprint(address()));
  });

  it("carries on when the tidied address cannot be saved", async () => {
    const { supabase } = database({ code: "PGRST204", message: "missing column" });
    await expect(
      refreshAddressPrebooking(supabase, { organizationId: "org-1", address: address() })
    ).resolves.toMatchObject({ pincode: "673121" });
  });

  it("recognizes an India Post address rejection without treating a weight error as one", () => {
    expect(isIndiaPostAddressError("Destination pincode 000000 not found")).toBe(true);
    expect(isIndiaPostAddressError("Weight must be at least 1 gram.")).toBe(false);
  });
});
