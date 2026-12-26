/**
 * Pure posting rules: business events -> balanced double-entry line sets.
 * All amounts are non-negative integer paise. No I/O here.
 */
import { interStateSplit, intraStateSplit, splitInclusiveTax } from "@/modules/ai-accountant/money";

export type GstComponent = "CGST" | "SGST" | "IGST" | "CESS";

export type PostingLine = {
  accountKey: string;
  debitPaise: number;
  creditPaise: number;
  memo?: string | null;
  party?: string | null;
  gstComponent?: GstComponent | null;
};

export type PostingEntry = {
  sourceType: string;
  sourceId: string;
  sourceEvent: string;
  entryDate: string;
  memo: string;
  lines: PostingLine[];
};

export type GstSplit = { cgstPaise: number; sgstPaise: number; igstPaise: number };

/** Marks GST that is the store's own figure, not worked out from the seller's rates. Never reword it: posted lines carry it. */
export const STORE_TAX = "GST from your store";

/**
 * Marks the income of a sale without GST lines because the seller's rate is 0%, so that it can be told
 * from a sale that still waits for a rate. Never reword it: posted lines carry it.
 */
export const ZERO_RATED = "GST 0% at your rate";

export const ZERO_GST: GstSplit = { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };

function dr(accountKey: string, paise: number, extra?: Partial<PostingLine>): PostingLine {
  return { accountKey, debitPaise: paise, creditPaise: 0, ...extra };
}

function cr(accountKey: string, paise: number, extra?: Partial<PostingLine>): PostingLine {
  return { accountKey, debitPaise: 0, creditPaise: paise, ...extra };
}

function assertPaise(label: string, value: number) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer paise amount.`);
  }
}

export function gstTotal(split: GstSplit) {
  return split.cgstPaise + split.sgstPaise + split.igstPaise;
}

/** Splits a tax amount into CGST+SGST (same state) or IGST. Unknown states default to IGST. */
export function splitTax(taxPaise: number, merchantState?: string | null, placeOfSupply?: string | null): GstSplit {
  assertPaise("tax", taxPaise);
  if (merchantState && placeOfSupply && merchantState === placeOfSupply) return intraStateSplit(taxPaise);
  return interStateSplit(taxPaise);
}

/** Drops zero lines and merges duplicates per account+side+gst component. */
export function normalizeLines(lines: PostingLine[]): PostingLine[] {
  const merged = new Map<string, PostingLine>();
  for (const line of lines) {
    assertPaise(`${line.accountKey} debit`, line.debitPaise);
    assertPaise(`${line.accountKey} credit`, line.creditPaise);
    if (line.debitPaise > 0 && line.creditPaise > 0) {
      throw new Error(`${line.accountKey} line has both a debit and a credit.`);
    }
    if (line.debitPaise === 0 && line.creditPaise === 0) continue;
    const side = line.debitPaise > 0 ? "D" : "C";
    const key = `${line.accountKey}|${side}|${line.gstComponent ?? ""}`;
    const existing = merged.get(key);
    if (existing) {
      existing.debitPaise += line.debitPaise;
      existing.creditPaise += line.creditPaise;
    } else {
      merged.set(key, { ...line });
    }
  }
  return [...merged.values()];
}

export function entryTotals(lines: PostingLine[]) {
  return lines.reduce(
    (acc, line) => ({ debitPaise: acc.debitPaise + line.debitPaise, creditPaise: acc.creditPaise + line.creditPaise }),
    { debitPaise: 0, creditPaise: 0 }
  );
}

export function assertBalanced(entry: PostingEntry): PostingEntry {
  const lines = normalizeLines(entry.lines);
  if (lines.length < 2) throw new Error(`${entry.sourceType}:${entry.sourceEvent} needs at least two non-zero lines.`);
  const totals = entryTotals(lines);
  if (totals.debitPaise !== totals.creditPaise) {
    throw new Error(
      `${entry.sourceType}:${entry.sourceEvent} is unbalanced (debit ${totals.debitPaise}, credit ${totals.creditPaise}).`
    );
  }
  return { ...entry, lines };
}

function gstLines(prefix: "gst_output" | "gst_input", split: GstSplit, side: "D" | "C", memo?: string): PostingLine[] {
  const make = side === "D" ? dr : cr;
  const extra = memo ? { memo } : {};
  return [
    make(`${prefix}_cgst`, split.cgstPaise, { ...extra, gstComponent: "CGST" }),
    make(`${prefix}_sgst`, split.sgstPaise, { ...extra, gstComponent: "SGST" }),
    make(`${prefix}_igst`, split.igstPaise, { ...extra, gstComponent: "IGST" }),
  ];
}

export type GstSource = "rates" | "store" | null;

export type OrderSaleInput = {
  orderId: string;
  orderNumber: string;
  entryDate: string;
  totalPaise: number;
  shippingPaise: number;
  /** COD collectable by India Post; the rest is treated as prepaid via gateway. */
  codPaise: number;
  /** Output GST on this sale. Zero when the merchant is not GST registered. */
  gst: GstSplit;
  /** Whose figure the GST is. "store" when the seller has no rate for every item. */
  source?: GstSource;
  customer?: string | null;
};

/**
 * Sale recognised when the shipment is booked: Dr COD receivable / gateway
 * receivable for the order total; Cr sales (net of tax and shipping), shipping
 * income and GST output.
 */
export function orderSaleEntry(input: OrderSaleInput): PostingEntry {
  assertPaise("order total", input.totalPaise);
  const codPaise = Math.min(input.codPaise, input.totalPaise);
  const taxPaise = gstTotal(input.gst);
  const shippingPaise = Math.min(input.shippingPaise, Math.max(0, input.totalPaise - taxPaise));
  const salesPaise = input.totalPaise - taxPaise - shippingPaise;
  if (salesPaise < 0) throw new Error(`Order ${input.orderNumber} tax exceeds its total.`);
  const party = input.customer ?? null;
  const income = input.source === "rates" && taxPaise === 0 ? { memo: ZERO_RATED } : {};
  return assertBalanced({
    sourceType: "order",
    sourceId: input.orderId,
    sourceEvent: "sale",
    entryDate: input.entryDate,
    memo: `Sale ${input.orderNumber}`,
    lines: [
      dr("cod_receivable", codPaise, { party }),
      dr("accounts_receivable", input.totalPaise - codPaise, { party }),
      cr("sales", salesPaise, income),
      cr("shipping_income", shippingPaise, income),
      ...gstLines("gst_output", input.gst, "C", input.source === "store" ? STORE_TAX : undefined),
    ],
  });
}

/** Net credit of an account over some lines. */
function creditOf(lines: PostingLine[], accountKey: string) {
  return lines.filter((line) => line.accountKey === accountKey).reduce((sum, line) => sum + line.creditPaise - line.debitPaise, 0);
}

export type TaxFixInput = {
  orderId: string;
  orderNumber: string;
  /** The day of the sale, so the tax lands in its month. */
  entryDate: string;
  /** The posted sale with earlier corrections. */
  lines: PostingLine[];
  gst: GstSplit;
  source: GstSource;
  /** What the customer paid for shipping. */
  shippingPaise: number;
  fixNumber: number;
  /** The seller asked to use the current rates for past orders. */
  retax?: boolean;
};

/**
 * Adds GST to a sale posted without it, or replaces the store's GST by that of the seller's rates, so
 * that the books end as if the sale had been posted with it. Null when there is nothing to add. GST
 * from the seller's rates, 0% included, is only worked out again with `retax`, and only by rates.
 */
export function taxFixEntry(input: TaxFixInput): PostingEntry | null {
  const posted = input.lines.filter((line) => line.accountKey.startsWith("gst_output_"));
  const byRates = input.source === "rates";
  const hasOwn = posted.some((line) => line.memo !== STORE_TAX) || input.lines.some((line) => line.memo === ZERO_RATED);
  if (hasOwn && !(input.retax && byRates)) return null;
  if (!byRates && (posted.length || gstTotal(input.gst) === 0)) return null;
  const change = {
    cgstPaise: input.gst.cgstPaise - creditOf(posted, "gst_output_cgst"),
    sgstPaise: input.gst.sgstPaise - creditOf(posted, "gst_output_sgst"),
    igstPaise: input.gst.igstPaise - creditOf(posted, "gst_output_igst"),
  };
  const isSame = !change.cgstPaise && !change.sgstPaise && !change.igstPaise;
  if (isSame && hasOwn) return null;
  const only = (sign: 1 | -1): GstSplit => ({
    cgstPaise: Math.max(0, sign * change.cgstPaise),
    sgstPaise: Math.max(0, sign * change.sgstPaise),
    igstPaise: Math.max(0, sign * change.igstPaise),
  });
  const salesPaise = creditOf(input.lines, "sales");
  const shippingPaise = creditOf(input.lines, "shipping_income");
  const morePaise = gstTotal(change);
  const lines: PostingLine[] = [];
  if (morePaise > 0) {
    const fromSales = Math.min(morePaise, salesPaise);
    if (morePaise - fromSales > shippingPaise) throw new Error(`Order ${input.orderNumber} tax exceeds its total.`);
    lines.push(dr("sales", fromSales), dr("shipping_income", morePaise - fromSales));
  } else {
    // Shipping gave some of the tax only when nothing was left of the sales, so it gets that back first.
    const toShipping = salesPaise > 0 ? 0 : Math.min(-morePaise, Math.max(0, input.shippingPaise - shippingPaise));
    lines.push(cr("sales", -morePaise - toShipping), cr("shipping_income", toShipping));
  }
  lines.push(...gstLines("gst_output", only(-1), "D"), ...gstLines("gst_output", only(1), "C", byRates ? undefined : STORE_TAX));
  // It was right already. Taking it out and in again records that it is now by the seller's own rate.
  if (isSame && gstTotal(input.gst) > 0) lines.push(...gstLines("gst_output", input.gst, "D"), ...gstLines("gst_output", input.gst, "C"));
  else if (isSame) {
    const [account, paise] = salesPaise > 0 ? (["sales", salesPaise] as const) : (["shipping_income", shippingPaise] as const);
    if (paise <= 0) return null;
    lines.push(dr(account, paise), cr(account, paise, { memo: ZERO_RATED }));
  }
  return assertBalanced({
    sourceType: "order",
    sourceId: input.orderId,
    sourceEvent: `tax_fix_${input.fixNumber}`,
    entryDate: input.entryDate,
    memo: `GST ${isSame ? "confirmed" : posted.length ? "corrected" : "added"} ${input.orderNumber}`,
    lines,
  });
}

/** One line per account and GST part, with what is left of its debits and credits. */
function netLines(lines: PostingLine[]): PostingLine[] {
  const net = new Map<string, PostingLine>();
  for (const line of lines) {
    const key = `${line.accountKey}|${line.gstComponent ?? ""}`;
    const paise = (net.get(key)?.debitPaise ?? 0) - (net.get(key)?.creditPaise ?? 0) + line.debitPaise - line.creditPaise;
    net.set(key, { ...line, ...net.get(key), debitPaise: Math.max(0, paise), creditPaise: Math.max(0, -paise) });
  }
  return [...net.values()];
}

/**
 * RTO: reverses the sale exactly as it was posted, with its tax and any tax added later (credit
 * note). Sales and shipping income go to sales returns.
 */
export function returnFromPosted(sale: { orderId: string; orderNumber: string; lines: PostingLine[] }, entryDate: string): PostingEntry {
  return assertBalanced({
    sourceType: "order",
    sourceId: sale.orderId,
    sourceEvent: "rto",
    entryDate,
    memo: `RTO ${sale.orderNumber}`,
    lines: netLines(
      reversalLines(sale.lines).map((line) => ({
        ...line,
        // It may now be the store's GST and the seller's together.
        memo: null,
        accountKey: line.accountKey === "sales" || line.accountKey === "shipping_income" ? "sales_returns" : line.accountKey,
      }))
    ),
  });
}

export type ShipmentChargeInput = {
  shipmentId: string;
  reference: string;
  entryDate: string;
  tariffPaise: number;
};

/** India Post tariff owed for a booked article (settled on the contract bill). */
export function shipmentChargeEntry(input: ShipmentChargeInput): PostingEntry {
  assertPaise("tariff", input.tariffPaise);
  return assertBalanced({
    sourceType: "shipment",
    sourceId: input.shipmentId,
    sourceEvent: "tariff",
    entryDate: input.entryDate,
    memo: `India Post postage ${input.reference}`,
    lines: [dr("shipping_expense", input.tariffPaise), cr("india_post_payable", input.tariffPaise, { party: "India Post" })],
  });
}

export type CodRemittanceInput = {
  reportRowId: string;
  article: string;
  entryDate: string;
  netPaise: number;
  commissionPaise: number;
};

/** India Post remits COD net of commission: Dr bank + commission, Cr COD receivable. */
export function codRemittanceEntry(input: CodRemittanceInput): PostingEntry {
  assertPaise("COD net", input.netPaise);
  assertPaise("COD commission", input.commissionPaise);
  return assertBalanced({
    sourceType: "cod_report_row",
    sourceId: input.reportRowId,
    sourceEvent: "remittance",
    entryDate: input.entryDate,
    memo: `COD remittance ${input.article}`,
    lines: [
      dr("bank", input.netPaise),
      dr("cod_commission", input.commissionPaise, { party: "India Post" }),
      cr("cod_receivable", input.netPaise + input.commissionPaise, { party: "India Post" }),
    ],
  });
}

/** COD that India Post did not pay and that is no longer expected. */
export function codShortfallEntry(input: { reportRowId: string; article: string; entryDate: string; amountPaise: number }): PostingEntry {
  assertPaise("COD shortfall", input.amountPaise);
  return assertBalanced({
    sourceType: "cod_report_row",
    sourceId: input.reportRowId,
    sourceEvent: "shortfall",
    entryDate: input.entryDate,
    memo: `COD not paid ${input.article}`,
    lines: [dr("cod_shortfall", input.amountPaise, { party: "India Post" }), cr("cod_receivable", input.amountPaise, { party: "India Post" })],
  });
}

/** Takes the loss back when the order comes back after all. */
export function codLossReturnedEntry(input: { orderId: string; orderNumber: string; entryDate: string; amountPaise: number }): PostingEntry {
  assertPaise("COD shortfall", input.amountPaise);
  return assertBalanced({
    sourceType: "order",
    sourceId: input.orderId,
    sourceEvent: "rto_shortfall",
    entryDate: input.entryDate,
    memo: `COD loss taken back ${input.orderNumber}`,
    lines: [dr("cod_receivable", input.amountPaise, { party: "India Post" }), cr("cod_shortfall", input.amountPaise, { party: "India Post" })],
  });
}

export type ExpenseInput = {
  expenseId: string;
  entryDate: string;
  categoryKey: string;
  /** Gross amount paid, including any GST. */
  totalPaise: number;
  /** Claimable input GST. Zero when no valid tax invoice or not registered. */
  itc: GstSplit;
  paymentAccountKey: string;
  vendor?: string | null;
  memo?: string | null;
};

export function expenseEntry(input: ExpenseInput): PostingEntry {
  assertPaise("expense", input.totalPaise);
  const itcPaise = gstTotal(input.itc);
  if (itcPaise > input.totalPaise) throw new Error("Input GST exceeds the expense amount.");
  const party = input.vendor ?? null;
  return assertBalanced({
    sourceType: "expense",
    sourceId: input.expenseId,
    sourceEvent: "expense",
    entryDate: input.entryDate,
    memo: input.memo || `Expense ${input.categoryKey}`,
    lines: [
      dr(input.categoryKey, input.totalPaise - itcPaise, { party }),
      ...gstLines("gst_input", input.itc, "D"),
      cr(input.paymentAccountKey, input.totalPaise, { party }),
    ],
  });
}

export type PurchaseInput = {
  purchaseId: string;
  entryDate: string;
  categoryKey: string;
  taxablePaise: number;
  gst: GstSplit;
  itcEligible: boolean;
  paymentAccountKey: string;
  vendor: string;
  invoiceNumber?: string | null;
};

/** Purchase invoice: ineligible GST is capitalised into the cost line. */
export function purchaseEntry(input: PurchaseInput): PostingEntry {
  assertPaise("taxable value", input.taxablePaise);
  const taxPaise = gstTotal(input.gst);
  const totalPaise = input.taxablePaise + taxPaise;
  const costPaise = input.itcEligible ? input.taxablePaise : totalPaise;
  return assertBalanced({
    sourceType: "purchase_invoice",
    sourceId: input.purchaseId,
    sourceEvent: "purchase",
    entryDate: input.entryDate,
    memo: `Purchase ${input.vendor}${input.invoiceNumber ? ` #${input.invoiceNumber}` : ""}`,
    lines: [
      dr(input.categoryKey, costPaise, { party: input.vendor }),
      ...(input.itcEligible ? gstLines("gst_input", input.gst, "D") : []),
      cr(input.paymentAccountKey, totalPaise, { party: input.vendor }),
    ],
  });
}

export type PlatformPaymentInput = {
  paymentId: string;
  entryDate: string;
  amountPaise: number;
  purpose: string;
  /** Input GST from the PostBus tax invoice when the merchant can claim it. */
  itc?: GstSplit;
};

/** PostBus subscription / add-on / AI credit payment captured via Razorpay. */
export function platformPaymentEntry(input: PlatformPaymentInput): PostingEntry {
  assertPaise("payment", input.amountPaise);
  const accountKey = input.purpose === "ai_credits" ? "ai_credits" : "platform_fees";
  const itc = input.itc ?? ZERO_GST;
  const itcPaise = gstTotal(itc);
  if (itcPaise > input.amountPaise) throw new Error("Input GST exceeds the payment amount.");
  return assertBalanced({
    sourceType: "payment",
    sourceId: input.paymentId,
    sourceEvent: "captured",
    entryDate: input.entryDate,
    memo: `PostBus ${input.purpose.replace(/_/g, " ")}`,
    lines: [
      dr(accountKey, input.amountPaise - itcPaise, { party: "PostBus" }),
      ...gstLines("gst_input", itc, "D"),
      cr("bank", input.amountPaise, { party: "PostBus" }),
    ],
  });
}

/** Mirror entry used to reverse a posted entry. */
export function reversalLines(lines: PostingLine[]): PostingLine[] {
  return lines.map((line) => ({ ...line, debitPaise: line.creditPaise, creditPaise: line.debitPaise }));
}

/** GST included in a gross amount at a rate, split by state. */
export function inclusiveGst(
  grossPaise: number,
  rateBps: number,
  merchantState?: string | null,
  placeOfSupply?: string | null
): { taxablePaise: number; gst: GstSplit } {
  if (rateBps <= 0) return { taxablePaise: grossPaise, gst: ZERO_GST };
  const { taxablePaise, taxPaise } = splitInclusiveTax(grossPaise, rateBps);
  return { taxablePaise, gst: splitTax(taxPaise, merchantState, placeOfSupply) };
}

export type CogsInput = {
  orderId: string;
  orderNumber: string;
  entryDate: string;
  /** For a return, the order's net cost in the books. It can be negative after a reversal by hand. */
  cogsPaise: number;
  returned?: boolean;
};

/** Cost of goods for a dispatched order (Dr COGS, Cr inventory); RTO brings the order's cost to zero. */
export function cogsEntry(input: CogsInput): PostingEntry {
  const paise = input.returned ? Math.abs(input.cogsPaise) : input.cogsPaise;
  assertPaise("COGS", paise);
  const lines = [dr("cogs", paise), cr("inventory", paise)];
  return assertBalanced({
    sourceType: "order",
    sourceId: input.orderId,
    sourceEvent: input.returned ? "rto_cogs" : "cogs",
    entryDate: input.entryDate,
    memo: `${input.returned ? "Stock returned" : "Cost of goods"} ${input.orderNumber}`,
    lines: input.returned && input.cogsPaise > 0 ? reversalLines(lines) : lines,
  });
}

export type CogsFixInput = {
  orderId: string;
  orderNumber: string;
  /** The order's booking day, so the correction lands in the month of the sale. */
  entryDate: string;
  postedPaise: number;
  expectedPaise: number;
  fixNumber: number;
};

/** Moves an order's posted cost to the expected cost; null when they already match. */
export function cogsFixEntry(input: CogsFixInput): PostingEntry | null {
  assertPaise("posted COGS", input.postedPaise);
  assertPaise("expected COGS", input.expectedPaise);
  const morePaise = input.expectedPaise - input.postedPaise;
  if (morePaise === 0) return null;
  const lines = [dr("cogs", Math.abs(morePaise)), cr("inventory", Math.abs(morePaise))];
  return assertBalanced({
    sourceType: "order",
    sourceId: input.orderId,
    sourceEvent: `cogs_fix_${input.fixNumber}`,
    entryDate: input.entryDate,
    memo: `Cost corrected ${input.orderNumber}`,
    lines: morePaise < 0 ? reversalLines(lines) : lines,
  });
}
