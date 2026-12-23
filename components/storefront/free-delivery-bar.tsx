import { Truck } from "lucide-react";
import { readableAccent } from "@/modules/storefront/config";
import { quoteDelivery, type DeliverySettings } from "@/modules/storefront/delivery";
import { formatStorePrice } from "@/modules/storefront/pricing";

/** How close the cart is to free delivery. Hidden when the store has no delivery charge to waive. */
export function FreeDeliveryBar({ delivery, subtotal, accent }: { delivery?: DeliverySettings; subtotal: number; accent: string }) {
  if (!delivery?.freeAbove || !delivery.charge) return null;
  const { amountToFree } = quoteDelivery(delivery, { goodsTotal: subtotal, preference: "PREPAID" });
  const free = amountToFree === null;
  return (
    <div className={`mb-3 rounded-2xl px-3 py-2.5 ${free ? "bg-emerald-50 text-emerald-800" : "bg-zinc-50 text-zinc-800"}`}>
      <p role="status" className="flex items-center gap-2 text-sm font-semibold tabular-nums">
        <Truck className="size-4 shrink-0" aria-hidden />
        {free ? "You've got free delivery" : `Add ${formatStorePrice(amountToFree)} more for free delivery`}
      </p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-200" aria-hidden>
        <div
          className="h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none"
          style={{ width: `${free ? 100 : Math.max(4, (subtotal / delivery.freeAbove) * 100)}%`, backgroundColor: free ? "#059669" : readableAccent(accent) }}
        />
      </div>
    </div>
  );
}
