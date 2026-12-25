import { formatMicros, toMicros } from "@/modules/wallet/money";

/**
 * What one AI reply costs a workspace once its free ones are used up, to follow "each reply". `priceMicros` is the
 * wallet's own price, null when it could not be read. Null for `billing` means that was not known either.
 */
export function replyCost(billing: "wallet" | "credits" | null, priceMicros: string | null): string {
  if (billing === "credits") return "uses 1 AI credit";
  if (billing === null) return "is charged";
  if (priceMicros === null) return "is paid from your wallet";
  if (priceMicros === "0") return "is free";
  return `uses ${formatMicros(toMicros(priceMicros), { maxFractionDigits: 6 })} from your wallet`;
}
