import type { PageContext } from "@/components/sidekick/use-page-context";

/** The three questions merchants ask most; shown on every page without its own list. */
export const DEFAULT_SUGGESTIONS = [
  "How do I book India Post orders?",
  "Why did my order fail?",
  "How do I recharge my wallet?",
] as const;

/** Questions about the record the merchant has open. */
const ENTITY_SUGGESTIONS: Record<NonNullable<PageContext["entityType"]>, string[]> = {
  order: ["Why did this order fail?", "Fix the address on this order", "How do I book this order?"],
  shipment: ["Where is this shipment?", "Why is this shipment delayed?", "How do I cancel this shipment?"],
  manifest: ["How do I send this manifest to the post office?", "Which orders are on this manifest?", "How do I book India Post orders?"],
};

/** Per-page suggestions, keyed by path prefix. The longest matching prefix wins. */
const PAGE_SUGGESTIONS: Array<{ prefix: string; questions: string[] }> = [
  {
    prefix: "/dashboard/orders",
    questions: ["Which bookings failed today?", "Book my ready orders", "Retry my failed bookings"],
  },
  {
    prefix: "/dashboard/shipments",
    questions: ["Which shipments are delayed?", "How do I track a shipment?", "Why did my order fail?"],
  },
  {
    prefix: "/dashboard/manifests",
    questions: ["How do I create a manifest?", "How do I send my manifest to the post office?", "How do I book India Post orders?"],
  },
  {
    prefix: "/dashboard/wallet",
    questions: ["How do I recharge my wallet?", "What is my wallet used for?", "Why is my wallet balance low?"],
  },
];

export function suggestionsFor(page: PageContext): readonly string[] {
  if (page.entityType) return ENTITY_SUGGESTIONS[page.entityType];
  let best: { prefix: string; questions: string[] } | null = null;
  for (const entry of PAGE_SUGGESTIONS) {
    const matches = page.path === entry.prefix || page.path.startsWith(`${entry.prefix}/`);
    if (matches && (!best || entry.prefix.length > best.prefix.length)) best = entry;
  }
  return best?.questions ?? DEFAULT_SUGGESTIONS;
}
