"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { loadCheckoutScript } from "@/components/billing/checkout-button";
import { Button } from "@/components/ui/button";
import { formatDate, formatPaise } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";

type AutopayCheckout = {
  keyId: string;
  razorpaySubscriptionId: string;
  amountPaise: number;
  startAt: string | null;
  name: string;
  description: string;
  prefill?: { email?: string; name?: string };
};

export function AutopayButton({
  planId,
  label,
  variant = "primary",
  disabled = false,
  onApproved,
}: {
  planId: string;
  label: string;
  variant?: "primary" | "secondary";
  disabled?: boolean;
  onApproved?: () => void;
}) {
  const client = useQueryClient();
  const [confirming, setConfirming] = useState(false);

  async function confirm(
    checkout: AutopayCheckout,
    response: { razorpay_payment_id: string; razorpay_subscription_id: string; razorpay_signature: string }
  ) {
    setConfirming(true);
    try {
      const result = await api<{ charged: boolean }>("/api/v1/billing/autopay/verify", {
        method: "POST",
        body: JSON.stringify({
          razorpayPaymentId: response.razorpay_payment_id,
          razorpaySubscriptionId: response.razorpay_subscription_id,
          razorpaySignature: response.razorpay_signature,
        }),
      });
      toast.success(
        checkout.startAt
          ? `You're all set. First payment of ${formatPaise(checkout.amountPaise)} on ${formatDate(checkout.startAt)}, then every month.`
          : result.charged
            ? "Your plan is active and renews every month."
            : "Approved. Your plan starts as soon as Razorpay confirms the payment."
      );
      await Promise.all([
        client.invalidateQueries({ queryKey: ["billing"] }),
        client.invalidateQueries({ queryKey: ["me"] }),
      ]);
      onApproved?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not confirm the payment setup. Reload the page to check.");
    } finally {
      setConfirming(false);
    }
  }

  const start = useMutation({
    mutationFn: async () => {
      const checkout = await api<AutopayCheckout>("/api/v1/billing/autopay", {
        method: "POST",
        body: JSON.stringify({ planId }),
      });
      await loadCheckoutScript();
      if (!window.Razorpay) throw new Error("Razorpay Checkout is unavailable.");
      const popup = new window.Razorpay({
        key: checkout.keyId,
        subscription_id: checkout.razorpaySubscriptionId,
        name: checkout.name,
        description: checkout.description,
        prefill: checkout.prefill ?? {},
        handler: (response: Parameters<typeof confirm>[1]) => void confirm(checkout, response),
      });
      popup.on("payment.failed", (response) => {
        toast.error(response.error?.description || "The payment was not approved.");
      });
      popup.open();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const busy = start.isPending || confirming;
  return (
    <Button type="button" variant={variant} className="w-full" onClick={() => start.mutate()} disabled={disabled || busy}>
      {confirming ? "Confirming…" : start.isPending ? "Starting…" : label}
    </Button>
  );
}
