/** What may leave PostBus for an AI app: a customer's name, city, state and PIN code, and nothing else. */

const HIDDEN = "[hidden]";
const EMAIL = /[^\s@,;:<>()]+@[^\s@,;:<>()]+\.[^\s@,;:<>()]+/g;
/** Anything people put between digits, including invisible characters. Bounded so far-apart numbers stay apart. */
const GAP = String.raw`[\s().\/_\-\u2010-\u2015\u200b-\u200f\u2060\ufeff]{0,4}`;
const COUNTRY = String.raw`(?:\+|00)?${GAP}91${GAP}`;
/**
 * An India Post tracking number is matched first and kept. Then phones are hidden even with letters
 * touching them: mobiles, landlines with their area code, and any unbroken run of 10 or more digits.
 */
const TRACKING_OR_PHONE = new RegExp(
  [
    String.raw`(?<![A-Za-z0-9])([A-Z]{2}\d{9}[A-Z]{2})(?![A-Za-z0-9])`,
    String.raw`\+?\d{10,}`,
    String.raw`(?<!\d)(?:${COUNTRY}|0${GAP})?[6-9](?:${GAP}\d){9}(?!\d)`,
    String.raw`(?<!\d)(?:\+|00)${GAP}91(?:${GAP}\d){10}(?!\d)`,
    String.raw`(?<!\d)0(?:${GAP}\d){9,10}(?!\d)`,
  ].join("|"),
  "gi"
);

/** First digit of each Indian and Arabic script block, whose ten digits follow in order. */
const NATIVE_ZEROS = [0x0660, 0x06f0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66, 0xff10];

function plainDigits(text: string) {
  return text.replace(/\p{Nd}/gu, (digit) => {
    const code = digit.codePointAt(0)!;
    const zero = NATIVE_ZEROS.find((start) => code >= start && code < start + 10);
    return zero === undefined ? digit : String(code - zero);
  });
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Free text with phone numbers, emails and the given address lines hidden. */
export function scrubText(value: unknown, max = 300, addressLines: readonly unknown[] = []): string | null {
  if (typeof value !== "string") return null;
  let text = value.trim();
  for (const line of addressLines) {
    // Very short lines ("to", "A1") would blank out ordinary words.
    const part = typeof line === "string" ? line.trim() : "";
    if (part.length >= 4) text = text.replace(new RegExp(escapeRegExp(part), "gi"), HIDDEN);
  }
  text = plainDigits(text.replace(EMAIL, HIDDEN)).replace(TRACKING_OR_PHONE, (_match, tracking?: string) => tracking ?? HIDDEN);
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

type Row = Record<string, unknown>;
const asRow = (value: unknown): Row => {
  const row = Array.isArray(value) ? value[0] : value;
  return row && typeof row === "object" ? (row as Row) : {};
};

export function customerSummary(order: Row) {
  const address = asRow(order.shipping_address);
  return {
    name: scrubText(asRow(order.customers).name ?? address.name, 100),
    city: scrubText(address.city, 100),
    state: scrubText(address.state, 100),
    pincode: scrubText(address.pincode, 12),
  };
}

/** The street lines of every address on an order, for scrubText. */
export function addressLinesOf(order: Row) {
  return [asRow(order.shipping_address), asRow(order.billing_address)].flatMap((address) => [address.line1, address.line2, address.line3]);
}
