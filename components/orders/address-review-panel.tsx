"use client";

import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/hooks/use-api";
import type { AddressSummary } from "@/types/api";

function originalLine(address?: AddressSummary | null) {
  const original = address?.original_shipping;
  if (!original) return "";
  return [original.name, original.phone, original.address1, original.address2, original.city, original.province, original.zip]
    .filter(Boolean)
    .join(", ");
}

export function AddressReviewPanel({
  orderId,
  address,
  locked,
  onSaved,
}: {
  orderId: string;
  address?: AddressSummary | null;
  locked: boolean;
  onSaved: () => void;
}) {
  const original = originalLine(address);
  const action = useMutation({
    mutationFn: () =>
      api(`/api/v1/orders/${orderId}/address/restore`, { method: "POST" }),
    onSuccess: () => {
      toast.success("Shipping address updated.");
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (!original) return null;

  return (
    <div className="mt-3 space-y-2 border-t border-border pt-3">
      <p className="text-xs">
        <span className="font-medium text-ink">Original Shopify address. </span>
        {original}
      </p>
      {locked ? null : (
        <Button type="button" size="sm" variant="dark-outline" disabled={action.isPending} onClick={() => action.mutate()}>
          Restore original
        </Button>
      )}
    </div>
  );
}
