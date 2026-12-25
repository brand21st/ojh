"use client";

import { useQuery } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import type { OrderRecord } from "@/types/api";

/** PIN warnings by order id. Advice only: a failed check shows nothing and never affects booking. */
export function usePinWarnings(orders: OrderRecord[]) {
  const orderIds = orders.map((order) => order.id);
  // The address is part of the key so that a corrected PIN is checked again at once.
  const key = orders.map(
    (order) => `${order.id}:${order.shippingAddress?.pincode ?? ""}:${order.shippingAddress?.state ?? ""}`
  );
  const query = useQuery({
    queryKey: ["order-pin-warnings", key.join(",")],
    enabled: orderIds.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
    refetchInterval: (current) => (current.state.data?.pending ? 1_500 : false),
    queryFn: () =>
      api<{ warnings: Array<{ orderId: string; message: string }>; pending: boolean }>("/api/v1/orders/pin-warnings", {
        method: "POST",
        body: JSON.stringify({ orderIds }),
      }),
  });
  return new Map((query.data?.warnings ?? []).map((row) => [row.orderId, row.message]));
}

export function PinWarningNote({ message, className }: { message?: string; className?: string }) {
  if (!message) return null;
  return (
    <p
      title={message}
      className={cn(
        "mt-0.5 flex items-start gap-1 whitespace-normal text-[11px] leading-snug text-amber-700 dark:text-amber-400",
        className
      )}
    >
      <TriangleAlert className="mt-px h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{message}</span>
    </p>
  );
}
