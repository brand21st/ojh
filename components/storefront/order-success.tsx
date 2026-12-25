"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { OnlinePaymentPanel, type OnlinePaymentHandle } from "@/components/storefront/online-payment";
import { formatStorePrice } from "@/modules/storefront/pricing";

export type StoreOrderReceipt = {
  orderNumber: string;
  total: number;
  advanceAmount: number;
  codAmount: number;
  paymentMethod: string;
  returnPolicy: string;
  /** Delivery charge inside the total, 0 when it was waived. Missing on stores that never charge and on older saved receipts. */
  delivery?: number;
  /** COD fee inside the total. */
  codFee?: number;
  /** Present when the customer chose to pay online through the merchant's Razorpay account. */
  onlinePayment?: OnlinePaymentHandle | null;
  customer?: { name: string; phone: string };
};

export type StoreOrderPaymentContext = {
  apiRef: { workspace?: string; publicId?: string; token?: string };
  storeName: string;
  accent: string;
};

export function StoreOrderSuccess({
  receipt,
  onContinue,
  payment,
}: {
  receipt: StoreOrderReceipt;
  onContinue: () => void;
  payment?: StoreOrderPaymentContext;
}) {
  const [paid, setPaid] = useState(false);
  const online = receipt.onlinePayment && payment ? receipt.onlinePayment : null;
  const pendingOnline = Boolean(online) && !paid;

  return (
    <div data-clarity-mask="true" className="flex min-h-screen items-center justify-center bg-zinc-50 px-4 py-8 text-center">
      <div className="w-full max-w-sm min-w-0 rounded-3xl bg-white p-6 shadow-xl ring-1 ring-zinc-100 sm:p-8">
        <span className="mx-auto flex size-20 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 motion-safe:animate-[store-check_520ms_ease-out]">
          <svg viewBox="0 0 24 24" className="size-11" fill="none" aria-hidden>
            <circle cx="12" cy="12" r="10" className="stroke-emerald-200" strokeWidth="1.5" />
            <path
              d="M7 12.5l3.2 3.2L17 8.8"
              className="stroke-emerald-600 motion-safe:animate-[store-tick_420ms_180ms_ease-out_both]"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
        <p className="mt-5 text-xs font-bold uppercase text-emerald-700">Order placed</p>
        <h1 className="mt-2 break-words text-2xl font-bold">Thank you for your order!</h1>
        <p className="mt-3 rounded-2xl bg-zinc-50 px-3 py-2 text-sm font-semibold">
          Order {receipt.orderNumber || "received"}
        </p>
        <p className="mt-2 text-sm text-zinc-500">
          {online
            ? pendingOnline
              ? "Your order is saved. Complete the payment below to confirm it."
              : "Your order is placed and paid."
            : "Your order is placed. Payment is still pending until the merchant confirms it."}
        </p>
        {online && payment ? (
          <OnlinePaymentPanel
            apiRef={payment.apiRef}
            handle={online}
            storeName={payment.storeName}
            accent={payment.accent}
            customer={receipt.customer ?? { name: "", phone: "" }}
            onStatus={(status) => setPaid(status === "PAID")}
          />
        ) : null}
        <dl className="mt-4 space-y-1.5 text-left text-sm">
          {receipt.delivery !== undefined ? (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">Delivery</dt>
              <dd className="font-semibold tabular-nums">{receipt.delivery > 0 ? formatStorePrice(receipt.delivery) : "Free"}</dd>
            </div>
          ) : null}
          {receipt.codFee ? (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">COD fee</dt>
              <dd className="font-semibold tabular-nums">{formatStorePrice(receipt.codFee)}</dd>
            </div>
          ) : null}
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Total</dt>
            <dd className="font-semibold tabular-nums">{formatStorePrice(receipt.total)}</dd>
          </div>
          {receipt.advanceAmount > 0 ? (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">Advance</dt>
              <dd className="font-semibold tabular-nums">{formatStorePrice(receipt.advanceAmount)}</dd>
            </div>
          ) : null}
          {receipt.codAmount > 0 ? (
            <div className="flex justify-between gap-3">
              <dt className="text-zinc-500">COD</dt>
              <dd className="font-semibold tabular-nums">{formatStorePrice(receipt.codAmount)}</dd>
            </div>
          ) : null}
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Method</dt>
            <dd className="min-w-0 text-right font-medium">{receipt.paymentMethod}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-zinc-500">Returns</dt>
            <dd className="min-w-0 text-right font-medium">{receipt.returnPolicy}</dd>
          </div>
        </dl>
        <Button type="button" className="mt-6 h-12 w-full rounded-2xl" onClick={onContinue}>
          Continue shopping
        </Button>
        <style>{`
          @keyframes store-check {
            from { transform: scale(0.72); opacity: 0.4; }
            to { transform: scale(1); opacity: 1; }
          }
          @keyframes store-tick {
            from { stroke-dasharray: 24; stroke-dashoffset: 24; }
            to { stroke-dasharray: 24; stroke-dashoffset: 0; }
          }
        `}</style>
      </div>
    </div>
  );
}
