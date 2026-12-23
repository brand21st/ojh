"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, Lock, Minus, Plus, ShoppingBag, Trash2, X } from "lucide-react";
import { FreeDeliveryBar } from "@/components/storefront/free-delivery-bar";
import { StoreImage } from "@/components/storefront/store-image";
import type { CartLine, StoreProduct } from "@/components/storefront/store-types";
import { formatStorePrice } from "@/modules/storefront/pricing";
import { cardName, priceLabel } from "@/modules/storefront/variants";
import { formatOrderWindow, orderWindowRemaining } from "@/modules/storefront/trending";
import { useDialogFocus } from "@/components/storefront/use-dialog-focus";
import { onAccent, readableAccent } from "@/modules/storefront/config";
import type { DeliverySettings } from "@/modules/storefront/delivery";

export function CartSheet({
  cart,
  accent,
  checkout,
  checkoutStep = "details",
  recommendations,
  suggestions = [],
  checkoutForm,
  orderUnclear = false,
  onOrderAnyway,
  delivery,
  coupon = false,
  onClose,
  onCheckout,
  onBack,
  onAdd,
  onDecrease,
  onRemove,
  onUngroup,
}: {
  cart: CartLine[];
  accent: string;
  checkout: boolean;
  checkoutStep?: "details" | "summary";
  recommendations: StoreProduct[];
  suggestions?: StoreProduct[];
  checkoutForm: ReactNode;
  /** An earlier order was sent but its answer never arrived. */
  orderUnclear?: boolean;
  onOrderAnyway?: () => void;
  delivery?: DeliverySettings;
  /** A coupon is applied, or an automatic one will be offered at checkout. */
  coupon?: boolean;
  onClose: () => void;
  onCheckout: () => void;
  onBack: () => void;
  onAdd: (product: StoreProduct) => void;
  onDecrease: (productId: string) => void;
  onRemove: (productId: string) => void;
  onUngroup?: (productId: string) => void;
}) {
  const [windowLeft, setWindowLeft] = useState<number | null>(null);
  // Escape closes the cart, but never checkout: that would discard the typed address.
  const dialogRef = useDialogFocus<HTMLDivElement>(() => { if (!checkout) onClose(); }, checkout ? "checkout" : "cart");
  useEffect(() => {
    const tick = () => setWindowLeft(orderWindowRemaining());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);
  const subtotal = cart.reduce((sum, line) => sum + line.product.price * line.quantity, 0);
  const compareTotal = cart.reduce(
    (sum, line) => sum + (line.product.compareAtPrice ?? line.product.price) * line.quantity,
    0
  );
  const savings = Math.max(0, compareTotal - subtotal);
  const chargesDelivery = Boolean(delivery && (delivery.charge > 0 || delivery.codFee > 0));
  const codEligible = cart.length > 0 && cart.every((line) => line.product.codEnabled);
  const estimatedAdvance = codEligible
    ? Math.round(
        cart.reduce(
          (sum, line) =>
            sum + line.product.price * line.quantity * (line.product.codAdvancePercent ?? 0) / 100,
          0
        ) * 100
      ) / 100
    : 0;

  const orderNotice = orderUnclear ? (
    <div role="status" className="shrink-0 border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <p>Your last order may have gone through. Check your WhatsApp or contact the store before ordering again.</p>
      <button type="button" className="mt-1 min-h-11 font-semibold underline underline-offset-2" onClick={onOrderAnyway}>
        I still want to order
      </button>
    </div>
  ) : null;

  if (checkout) {
    return (
      <div
        ref={dialogRef}
        className="fixed inset-0 z-50 flex h-dvh min-h-0 w-full flex-col bg-white"
        role="dialog"
        aria-modal="true"
        aria-label="Checkout"
      >
        <header className="flex shrink-0 items-center gap-1 border-b border-zinc-100 px-3 py-2.5 md:px-6">
          <button type="button" className="flex size-11 items-center justify-center rounded-full hover:bg-zinc-100" onClick={onBack} aria-label="Back to cart">
            <ArrowLeft className="size-5" />
          </button>
          <div className="min-w-0 flex-1">
            <h2 className="font-bold">{checkoutStep === "summary" ? "Review & place order" : "Checkout"}</h2>
            <p className="flex items-center gap-1 text-xs text-emerald-700"><Lock className="size-3" aria-hidden />Secure checkout</p>
          </div>
          <button type="button" className="flex size-11 items-center justify-center rounded-full hover:bg-zinc-100" onClick={onClose} aria-label="Close checkout">
            <X className="size-5" />
          </button>
        </header>
        {orderNotice}
        {checkoutForm}
      </div>
    );
  }

  return (
    <div ref={dialogRef} className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-label="Your cart">
      <button className="absolute inset-0 cursor-default" type="button" tabIndex={-1} onClick={onClose} aria-label="Close cart" />
      <section className="absolute inset-x-0 bottom-0 flex max-h-[94dvh] w-full flex-col rounded-t-[1.75rem] bg-white shadow-2xl sm:inset-y-0 sm:left-auto sm:right-0 sm:w-[min(100%,440px)] sm:max-h-none sm:rounded-none">
        <header className="flex shrink-0 items-center gap-1 border-b border-zinc-100 px-3 py-2.5 sm:gap-2 sm:px-4 sm:py-3">
          <span className="flex size-11 items-center justify-center rounded-full bg-zinc-100">
            <ShoppingBag className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="font-bold">Your cart</h2>
            <p className="text-xs text-zinc-500">{cart.reduce((sum, line) => sum + line.quantity, 0)} items</p>
          </div>
          <button type="button" className="flex size-11 items-center justify-center rounded-full hover:bg-zinc-100" onClick={onClose} aria-label="Close" data-autofocus>
            <X className="size-5" />
          </button>
        </header>

        {orderNotice}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {!cart.length ? (
            <div className="flex min-h-72 flex-col items-center justify-center text-center">
              <span className="flex size-16 items-center justify-center rounded-full bg-zinc-100 text-zinc-400">
                <ShoppingBag className="size-7" />
              </span>
              <p className="mt-4 font-bold">Your cart is empty</p>
              <p className="mt-1 max-w-56 text-sm text-zinc-500">Add a trending product to start your order.</p>
              {suggestions.length ? (
                <div className="mt-5 w-full space-y-2 text-left">
                  {suggestions.slice(0, 3).map((product) => (
                    <div key={product.id} className="flex items-center gap-3 rounded-2xl bg-zinc-50 p-2">
                      <div className="relative size-12 shrink-0 overflow-hidden rounded-xl bg-zinc-100"><StoreImage src={product.imageUrls[0]} alt="" sizes="48px" /></div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{cardName(product)}</p>
                        <p className="text-xs font-bold">{priceLabel(product)}</p>
                      </div>
                      <button type="button" className="h-10 rounded-xl px-3 text-xs font-bold text-white" style={onAccent(accent)} aria-label={product.group ? `Choose options for ${cardName(product)}` : undefined} onClick={() => onAdd(product)}>{product.group ? "Choose options" : "Add"}</button>
                    </div>
                  ))}
                </div>
              ) : (
                <button type="button" className="mt-5 h-11 rounded-2xl px-6 text-sm font-bold text-white" style={onAccent(accent)} onClick={onClose}>Continue shopping</button>
              )}
            </div>
          ) : (
            <>
              <FreeDeliveryBar delivery={delivery} subtotal={subtotal} accent={accent} coupon={coupon} />
              <div className="space-y-3">
                {cart.map((line) => (
                  <article key={line.product.id} className="flex gap-3 rounded-2xl border border-zinc-100 bg-white p-2.5 shadow-sm">
                    <div className="relative size-20 shrink-0 overflow-hidden rounded-xl bg-zinc-100">
                      <StoreImage src={line.product.imageUrls[0]} alt="" sizes="80px" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <h3 className="line-clamp-2 text-sm font-semibold">{line.product.name}</h3>
                          {line.bundle ? <div className="my-1 text-xs text-zinc-500"><p>{line.bundle.components.map((item) => `${item.quantity} x ${item.product.name}`).join(" + ")}</p><button type="button" className="mt-1 underline" onClick={() => onUngroup?.(line.product.id)}>Edit items (removes bundle discount)</button></div> : null}
                          <p className="mt-1 text-sm font-bold">{formatStorePrice(line.product.price)}</p>
                          {line.product.onHand > 0 && line.product.onHand <= (line.product.lowStockThreshold ?? 5) ? <p className="text-xs font-medium text-amber-700">Only {line.product.onHand} left</p> : null}
                        </div>
                        {!checkout ? (
                          <button type="button" className="flex size-9 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100 hover:text-red-600" onClick={() => onRemove(line.product.id)} aria-label={`Remove ${line.product.name}`}>
                            <Trash2 className="size-4" />
                          </button>
                        ) : null}
                      </div>
                      <div className="mt-2 flex items-center justify-between">
                        {!checkout ? (
                          <div className="flex h-9 items-center rounded-xl border border-zinc-200">
                            <button type="button" className="flex size-9 items-center justify-center active:scale-90" onClick={() => onDecrease(line.product.id)} aria-label={`Decrease ${line.product.name}`}>
                              <Minus className="size-3.5" />
                            </button>
                            <span className="w-7 text-center text-sm font-bold tabular-nums">{line.quantity}</span>
                            <button type="button" className="flex size-9 items-center justify-center active:scale-90" onClick={() => onAdd(line.product)} aria-label={`Increase ${line.product.name}`}>
                              <Plus className="size-3.5" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs text-zinc-500">Qty {line.quantity}</span>
                        )}
                        <span className="text-sm font-bold">{formatStorePrice(line.product.price * line.quantity)}</span>
                      </div>
                    </div>
                  </article>
                ))}
              </div>

              {!checkout && recommendations.length ? (
                <section className="mt-6">
                  <h3 className="font-bold">Customers also add</h3>
                  <p className="mt-0.5 text-xs text-zinc-500">Popular with the items in your cart.</p>
                  <div className="mt-3 space-y-2">
                    {recommendations.slice(0, 3).map((product) => (
                      <div key={product.id} className="flex items-center gap-3 rounded-2xl bg-zinc-50 p-2">
                        <div className="relative size-14 shrink-0 overflow-hidden rounded-xl bg-zinc-100">
                          <StoreImage src={product.imageUrls[0]} alt="" sizes="56px" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold">{cardName(product)}</p>
                          <p className="text-xs font-bold">{priceLabel(product)}</p>
                        </div>
                        <button
                          type="button"
                          className="h-10 rounded-xl border bg-white px-3 text-xs font-bold active:scale-95"
                          style={{ borderColor: readableAccent(accent), color: readableAccent(accent) }}
                          aria-label={product.group ? `Choose options for ${cardName(product)}` : undefined}
                          onClick={() => onAdd(product)}
                        >
                          {product.group ? "Choose options" : "+ Add"}
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {!checkout ? (
              <section className="mt-6 space-y-2 rounded-2xl bg-zinc-50 p-4 text-sm">
                {savings > 0 ? (
                  <div className="flex justify-between font-medium text-emerald-700">
                    <span>You save</span>
                    <span>− {formatStorePrice(savings)}</span>
                  </div>
                ) : null}
                {estimatedAdvance > 0 ? (
                  <>
                    <div className="flex justify-between text-zinc-600">
                      <span>COD advance</span>
                      <span>{formatStorePrice(estimatedAdvance)}</span>
                    </div>
                    {chargesDelivery ? null : (
                      <div className="flex justify-between text-zinc-600">
                        <span>Pay on delivery</span>
                        <span>{formatStorePrice(Math.max(0, subtotal - estimatedAdvance))}</span>
                      </div>
                    )}
                  </>
                ) : null}
                <div className="flex justify-between border-t border-zinc-200 pt-2 text-base font-bold first:border-t-0 first:pt-0">
                  <span>Subtotal</span>
                  <span>{formatStorePrice(subtotal)}</span>
                </div>
                {chargesDelivery ? <p className="text-xs text-zinc-500">Delivery calculated at checkout</p> : null}
              </section>
              ) : null}
            </>
          )}
        </div>

        {cart.length ? (
          <footer className="shrink-0 border-t border-zinc-100 bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            {windowLeft ? <p className="mb-2 text-center text-xs font-semibold text-zinc-700">Today&apos;s order window closes in {formatOrderWindow(windowLeft)}</p> : <p className="mb-2 text-center text-xs text-zinc-500">Orders after 6:00 pm IST are queued for the next day.</p>}
            <button
              type="button"
              className="h-12 w-full rounded-2xl text-sm font-bold text-white shadow-sm transition active:scale-[0.99]"
              style={onAccent(accent)}
              onClick={onCheckout}
            >
              Proceed to checkout · {formatStorePrice(subtotal)}
            </button>
            <button type="button" className="mt-2 h-11 w-full text-sm font-semibold text-zinc-600" onClick={onClose}>
              Continue shopping
            </button>
          </footer>
        ) : null}
      </section>
    </div>
  );
}
