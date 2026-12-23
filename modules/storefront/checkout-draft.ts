import type { CheckoutValues } from "@/components/storefront/fast-checkout";
import { DEFAULT_INDIAN_STATE } from "@/lib/indian-states";

/** Which address the buyer is using: typed for a number, or one of that number's saved addresses. */
export type AddressChoice = {
  manualFor: string | null;
  chosen: { phone: string; id: string } | null;
  /** The number whose saved address filled the form, so another number never inherits it. */
  savedFor: string | null;
};

export type CheckoutDraft = AddressChoice & { values: CheckoutValues };

/** Holds an unsent checkout while the shopper goes back to the cart. In memory only: it has customer details. */
export function createCheckoutDraft() {
  let draft: CheckoutDraft | null = null;
  return {
    get: () => draft,
    save: (next: CheckoutDraft) => {
      draft = next;
    },
    clear: () => {
      draft = null;
    },
  };
}

export type CheckoutDraftStore = ReturnType<typeof createCheckoutDraft>;

export function checkoutDefaults(draft: CheckoutDraft | null, options: { phone: string; prepaid: boolean; cod: boolean }): CheckoutValues {
  const values: CheckoutValues = draft?.values ?? {
    customerName: "",
    phone: options.phone,
    line1: "",
    line2: "",
    city: "",
    state: DEFAULT_INDIAN_STATE,
    pincode: "",
    saveAddress: true,
  };
  // The cart can change between visits, so a payment choice is kept only while it is still offered.
  const kept = values.paymentPreference;
  const allowed = kept === "COD" ? options.cod : kept === "PREPAID" ? options.prepaid : false;
  return { ...values, paymentPreference: allowed ? kept : options.cod ? "COD" : "PREPAID" };
}
