import Link from "next/link";
import { ArrowRight, Banknote, Boxes, MessageCircle, ShoppingBag, Store, type LucideIcon } from "lucide-react";
import { AutoSlider } from "@/components/landing/auto-slider";

type UseCase = {
  icon: LucideIcon;
  seller: string;
  before: string;
  after: string;
  better: string;
  link: { href: string; label: string };
};

/** What the product does for each kind of seller. Not customer quotes: those go in reviews-data.ts. */
const useCases: readonly UseCase[] = [
  {
    icon: ShoppingBag,
    seller: "Shopify store",
    before: "Copy each order's name, address and PIN code into the India Post portal.",
    after: "Orders arrive on their own, and the tracking number goes back to Shopify after booking.",
    better: "Less typing and fewer address mistakes",
    link: { href: "/shopify-india-post", label: "Shopify and India Post" },
  },
  {
    icon: Store,
    seller: "WooCommerce store",
    before: "Paste tracking numbers into orders one at a time.",
    after: "Orders are imported, and PostBus can add the tracking link to each order when you turn that on.",
    better: "Buyers can follow the parcel themselves",
    link: { href: "/woocommerce-india-post", label: "WooCommerce and India Post" },
  },
  {
    icon: MessageCircle,
    seller: "WhatsApp and phone seller",
    before: "Keep orders across chats, calls and notebooks.",
    after: "Add them as manual orders, or send a link where buyers fill in their own details.",
    better: "Every order in one list",
    link: { href: "/features", label: "See order features" },
  },
  {
    icon: Banknote,
    seller: "Cash on delivery seller",
    before: "Type the amount to collect again for every booking.",
    after: "The COD amount goes to India Post with the booking, and a missing amount is flagged first.",
    better: "Fewer wrong collection amounts",
    link: { href: "/guides/india-post-cod-charges", label: "India Post COD charges" },
  },
  {
    icon: Boxes,
    seller: "High-volume seller",
    before: "Book parcels and print labels one by one.",
    after: "Book a day's orders together and print the labels as one PDF, on Pro and Business plans.",
    better: "More parcels ready before pickup",
    link: { href: "/pricing", label: "Compare plans" },
  },
];

export function SellerUseCases() {
  return (
    <AutoSlider
      id="use-cases"
      eyebrow="Use cases"
      title="How sellers use PostBus"
      description="Find the way you sell, and see what changes in your India Post work."
      itemName="use case"
      items={useCases.map((useCase) => ({
        key: useCase.seller,
        content: (
          <article className="flex h-full flex-col rounded-[24px] border border-border bg-white p-6">
            <span className="inline-flex size-11 items-center justify-center rounded-2xl bg-brand text-white">
              <useCase.icon className="size-5" aria-hidden="true" />
            </span>
            <h3 className="mt-4 text-lg font-semibold tracking-tight text-ink">{useCase.seller}</h3>
            <dl className="mt-4 space-y-4 text-sm leading-relaxed">
              <div>
                <dt className="font-semibold text-muted">Without PostBus</dt>
                <dd className="mt-1 text-muted">{useCase.before}</dd>
              </div>
              <div>
                <dt className="font-semibold text-brand-dark">With PostBus</dt>
                <dd className="mt-1 text-ink">{useCase.after}</dd>
              </div>
              <div className="rounded-2xl bg-emerald-50 px-4 py-3">
                <dt className="font-semibold text-emerald-800">What gets better</dt>
                <dd className="mt-0.5 text-emerald-900">{useCase.better}</dd>
              </div>
            </dl>
            <Link
              href={useCase.link.href}
              className="mt-auto inline-flex items-center gap-1.5 pt-5 text-sm font-bold text-brand-dark hover:underline"
            >
              {useCase.link.label}
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </article>
        ),
      }))}
    />
  );
}
