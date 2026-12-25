/** Page to come back to after a gateway checkout: ad parameters and hashes are left out. */
export function paymentReturnUrl(href: string) {
  const { origin, pathname } = new URL(href);
  return `${origin}${pathname}`;
}

/** Online payment is requested only when the store has a gateway and the confirmed quote has something due now. */
export function onlinePaymentFields(hasGateway: boolean, amountDueNow: number | undefined, href: string) {
  return hasGateway && Number(amountDueNow ?? 0) > 0 ? { payOnline: true as const, returnUrl: paymentReturnUrl(href) } : {};
}
