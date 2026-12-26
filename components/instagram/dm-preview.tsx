import { campaignText } from "@/modules/instagram/campaign-text";
import type { ChosenProduct } from "@/modules/instagram/products";

type Line = { name: string; price: string };

/** As long as a real link, so that the length is right. */
const exampleLink = (index: number) => `https://www.postbus.in/ig/example-link-00${index + 1}`;
const EXAMPLES: Line[] = [
  { name: "Green cotton saree", price: "₹1,499" },
  { name: "Block print kurta", price: "₹899" },
];

/** The products that a DM names: those for sale, and two sizes of one product once. */
function linesOf(products: ChosenProduct[]): Line[] {
  const cards = new Map(products.filter(({ state }) => state === "for_sale").map((product) => [product.cardId, product]));
  return [...cards.values()].map(({ name, price }) => ({ name: name ?? "", price: price ?? "" }));
}

export function Bubble({ text }: { text: string }) {
  return (
    <div className="rounded-2xl bg-surface-soft p-4">
      <p dir="auto" className="w-fit max-w-full whitespace-pre-wrap rounded-2xl rounded-bl-md border border-border bg-card px-3.5 py-2.5 text-sm text-foreground [overflow-wrap:anywhere]">
        {text}
      </p>
    </div>
  );
}

/** The DM as a customer gets it. The links are text only: a tap on a real one is counted as a customer's. */
export function DmPreview({ message, products, missing }: { message: string; products: ChosenProduct[] | "ai"; missing?: "loading" | "failed" }) {
  const lines = products === "ai" ? EXAMPLES : linesOf(products);
  const text = campaignText({ message: message.trim() || "Your message", products: lines.map((line, index) => ({ ...line, url: exampleLink(index) })) });
  const note = () => {
    if (products === "ai") return "These are example products. AI picks the real ones for each post from its caption.";
    if (missing === "loading") return "Loading the products.";
    if (missing === "failed") return "The products could not be loaded, so they are missing here.";
    if (!products.length) return "Choose products to see them here.";
    return lines.length ? "The links are examples. Each person gets their own." : "None of these products is for sale now, so no DM goes out.";
  };
  return (
    <section aria-label="Preview of the DM" className="space-y-3">
      <Bubble text={text} />
      <p className="text-xs text-muted">{note()}</p>
    </section>
  );
}
