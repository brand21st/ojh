import { formatNumber } from "@/lib/format";

/** Shown while sales of the month have no GST in the books, because it is not known. */
export function untaxedNote(netProfitPaise: number, ordersUntaxed: number) {
  const word = netProfitPaise < 0 ? "loss may be bigger" : "profit may be too high";
  return `Your ${word} because ${formatNumber(ordersUntaxed)} ${ordersUntaxed === 1 ? "order has" : "orders have"} no GST rate.`;
}
