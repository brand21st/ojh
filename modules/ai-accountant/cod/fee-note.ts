/** Shown while COD waits for a payment report, the only place India Post's COD fees are known from. */
export function codFeeNote(netProfitPaise: number) {
  return `COD fees are not all counted yet, so your real ${netProfitPaise < 0 ? "loss may be a little bigger" : "profit may be a little lower"}.`;
}
