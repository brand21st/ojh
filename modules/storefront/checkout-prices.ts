import type { CartLine } from "@/components/storefront/store-types";
import { roundMoney } from "@/modules/orders/payment";

export type QuotedGoods = {
  subtotal: number;
  items: Array<{ productId: string; unitPrice: number }>;
  bundles: Array<{ id: string; total: number }>;
};

/**
 * Prices for the checkout's item rows, from the server's quote once there is one, so they add up
 * to its total even when the cart is out of date. MRP comes from the cart; the quote has none.
 */
export function checkoutPrices(cart: CartLine[], quote?: QuotedGoods) {
  const lines = cart.map((line) => {
    // Items bought alone come before bundle items in the quote, so the first match is this line.
    const quoted = line.bundle
      ? quote?.bundles.find((bundle) => bundle.id === line.bundle?.id)?.total
      : quote?.items.find((item) => item.productId === line.product.id)?.unitPrice;
    const unit = quoted ?? line.product.price;
    const compare = line.product.compareAtPrice ?? 0;
    return {
      amount: roundMoney(unit * line.quantity),
      compareAmount: compare > unit ? roundMoney(compare * line.quantity) : null,
    };
  });
  const sum = (amounts: number[]) => roundMoney(amounts.reduce((total, amount) => total + amount, 0));
  const subtotal = quote?.subtotal ?? sum(lines.map((line) => line.amount));
  const mrpTotal = Math.max(subtotal, sum(lines.map((line) => line.compareAmount ?? line.amount)));
  return { lines, subtotal, mrpTotal, mrpSavings: roundMoney(mrpTotal - subtotal) };
}
