import Link from "next/link";
import { ArrowRight, Check } from "lucide-react";
import { Container } from "@/components/ui/container";
import { SectionHeading } from "@/components/ui/section-heading";

const points = [
  "Shopify and WooCommerce COD orders arrive with the amount to collect. For manual orders, you enter it.",
  "The amount goes to India Post with the booking, so nobody types it twice.",
  "A COD parcel with no amount is flagged before it is booked.",
] as const;

/** Same figures as /guides/india-post-cod-charges. Update both together. */
const feeExamples = [
  { amount: "₹500", fee: "₹8.00" },
  { amount: "₹999", fee: "₹15.98" },
  { amount: "₹2,500", fee: "₹40.00" },
] as const;

export function CodSection() {
  return (
    <section id="cod" className="bg-white py-14 sm:py-20 lg:py-24">
      <Container>
        <div className="grid items-center gap-10 lg:grid-cols-2 lg:gap-16">
          <div>
            <SectionHeading
              align="left"
              eyebrow="Cash on delivery"
              title="Ship India Post COD orders without extra work."
              description="Book COD and prepaid parcels from the same list. India Post collects the cash from your buyer and pays you under your COD agreement."
            />
            <ul className="mt-6 space-y-3">
              {points.map((point) => (
                <li key={point} className="flex items-start gap-3 text-sm font-medium text-ink sm:text-base">
                  <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                    <Check className="size-3.5 stroke-[3]" aria-hidden="true" />
                  </span>
                  {point}
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-[28px] border border-border bg-surface p-6 sm:p-8">
            <h3 className="text-xl font-semibold text-ink">What India Post charges for COD</h3>
            <table className="mt-5 w-full text-left text-sm">
              <thead>
                <tr className="text-muted">
                  <th scope="col" className="pb-3 font-medium">Amount collected</th>
                  <th scope="col" className="pb-3 text-right font-medium">COD fee</th>
                </tr>
              </thead>
              <tbody>
                {feeExamples.map((row) => (
                  <tr key={row.amount} className="border-t border-border">
                    <td className="py-3.5 text-ink">{row.amount}</td>
                    <td className="py-3.5 text-right font-semibold text-ink">{row.fee}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-4 text-sm leading-relaxed text-muted">
              1.6% on amounts up to ₹6,500, before GST and postage. India Post bills this, not
              PostBus. You need a COD agreement with India Post, and the rate written there applies.
            </p>
            <Link
              href="/guides/india-post-cod-charges"
              className="mt-5 inline-flex items-center gap-1.5 text-sm font-bold text-brand-dark hover:underline"
            >
              Read the India Post COD charges guide
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </Container>
    </section>
  );
}
