import { z } from "zod";
import { roundMoney } from "@/modules/orders/payment";

// Shared with client components: keep this file free of server imports.

const rupees = z.number().refine((value) => roundMoney(value) === value, "Use at most 2 decimal places.");
const charge = rupees.min(0, "Enter 0 or more.").max(5000, "Enter ₹5,000 or less.");

/** Every amount is required, so a partial save cannot reset the others. */
export const deliverySettingsSchema = z.object({
  version: z.literal(1).default(1),
  charge,
  freeAbove: rupees.positive("Enter an amount above 0, or leave it empty.").nullable(),
  codFee: charge,
});

export type DeliverySettings = z.infer<typeof deliverySettingsSchema>;
export type DeliveryQuote = { charge: number; codFee: number; total: number; amountToFree: number | null };

export const DEFAULT_DELIVERY: DeliverySettings = { version: 1, charge: 0, freeAbove: null, codFee: 0 };

export function normalizeDelivery(value: unknown): DeliverySettings {
  return deliverySettingsSchema.safeParse(value).data ?? DEFAULT_DELIVERY;
}

/** `goodsTotal` is the item total after coupons. The COD fee applies even when delivery is free. */
export function quoteDelivery(settings: DeliverySettings, input: { goodsTotal: number; preference: "PREPAID" | "COD" }): DeliveryQuote {
  const free = settings.freeAbove !== null && input.goodsTotal >= settings.freeAbove;
  const charge = free ? 0 : settings.charge;
  const codFee = input.preference === "COD" ? settings.codFee : 0;
  return {
    charge,
    codFee,
    total: roundMoney(charge + codFee),
    amountToFree: charge > 0 && settings.freeAbove !== null ? roundMoney(settings.freeAbove - input.goodsTotal) : null,
  };
}

export type DeliveryForm = Record<"charge" | "freeAbove" | "codFee", string>;

/** Reads the dashboard fields. An empty charge or fee is 0; an empty free delivery amount turns free delivery off. */
export function parseDeliveryForm(form: DeliveryForm): { value: DeliverySettings | null; errors: Partial<DeliveryForm> } {
  const errors: Partial<DeliveryForm> = {};
  const amount = (field: keyof DeliveryForm, empty: number | null) => {
    const text = form[field].replace(/[\s,]/g, "");
    if (!text) return empty;
    const value = Number(text);
    if (/^-?\d+(\.\d*)?$/.test(text) && Number.isFinite(value)) return value;
    errors[field] = "Enter an amount in rupees, like 60.";
    return empty;
  };
  const parsed = deliverySettingsSchema.safeParse({ charge: amount("charge", 0), freeAbove: amount("freeAbove", null), codFee: amount("codFee", 0) });
  for (const issue of parsed.error?.issues ?? []) errors[issue.path[0] as keyof DeliveryForm] ??= issue.message;
  return { value: parsed.success && !Object.keys(errors).length ? parsed.data : null, errors };
}
