export type ImportNoteTotals = {
  source: "shopify" | "woocommerce";
  grouped: number;
  notGrouped: number;
  groupErrors: number;
  partlyRead: number;
};

const VARIANTS_READ = { shopify: 50, woocommerce: 100 };

/** What an import did with sizes and colours, one sentence per line. */
export function importNotes({ source, grouped, notGrouped, groupErrors, partlyRead }: ImportNoteTotals): string[] {
  const stores = (count: number) => `${count} store ${count === 1 ? "product" : "products"}`;
  const notes: string[] = [];
  if (grouped) notes.push(`Grouped ${grouped} ${grouped === 1 ? "product" : "products"}.`);
  if (notGrouped) {
    notes.push(
      `${stores(notGrouped)} ${notGrouped === 1 ? "has" : "have"} sizes or colours that were not grouped. ` +
        `Check ${notGrouped === 1 ? "it" : "them"} in Inventory.`
    );
  }
  if (groupErrors) notes.push(`${stores(groupErrors)} could not be grouped because of an error. Import again to retry.`);
  if (partlyRead) {
    notes.push(`Only the first ${VARIANTS_READ[source]} variants of ${stores(partlyRead)} were read.`);
  }
  return notes;
}
