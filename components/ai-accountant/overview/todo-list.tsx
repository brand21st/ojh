import type { ReactNode } from "react";
import { Landmark, PackageSearch, RefreshCw, Truck, type LucideIcon } from "lucide-react";
import { MISSING_COSTS_HREF, MISSING_RATES_HREF } from "@/components/ai-accountant/features";
import type { BooksUpdate } from "@/components/ai-accountant/overview/books-update";
import { Tile, type Tone } from "@/components/ai-accountant/look";
import { TextLink, countOf } from "@/components/ai-accountant/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { Overview } from "@/modules/ai-accountant/overview";

const BASE = "/dashboard/ai-accountant";

/** What makes the figures wrong or incomplete, biggest effect first. Shows nothing when nothing is left. The GST question has its own card. */
export function TodoList({ overview, update }: { overview: Overview; update: BooksUpdate }) {
  const { gst, cod, todo } = overview;
  const items: Array<{ icon: LucideIcon; tone: Tone; text: string; action: ReactNode }> = [];
  const add = (icon: LucideIcon, tone: Tone, text: string, label: string, href: string) => items.push({ icon, tone, text, action: <TextLink href={href}>{label}</TextLink> });

  if (update.phase === "failed") {
    items.push({
      icon: RefreshCw,
      tone: "rose",
      text: "Update your books: the last update failed",
      action: (
        <Button size="sm" variant="link" className="h-10 text-sm" onClick={update.ask}>
          Try again
        </Button>
      ),
    });
  }
  if (todo.itemsMissingCost) {
    add(PackageSearch, "blue", `Add costs for ${countOf(todo.itemsMissingCost, "product")} (covers ${countOf(todo.ordersCovered, "order")})`, "Add costs", MISSING_COSTS_HREF);
  }
  if (cod.needsReview) {
    add(Truck, "amber", `${countOf(cod.needsReview, "COD payment is", "COD payments are")} short or ${cod.needsReview === 1 ? "doesn’t" : "don’t"} match`, "Review", `${BASE}/cod`);
  }
  // Rates only matter to a seller who is registered.
  if (gst.registered && todo.itemsMissingRate) add(Landmark, "fuchsia", `Add a GST rate for ${countOf(todo.itemsMissingRate, "product")}`, "Add rates", MISSING_RATES_HREF);

  if (!items.length) return null;
  return (
    <section aria-labelledby="todo-heading" className="space-y-2">
      <h2 id="todo-heading" className="text-sm font-semibold text-ink">
        To do
      </h2>
      <Card>
        <ul className="divide-y divide-border px-4">
          {items.map(({ icon, tone, text, action }) => (
            <li key={text} data-tone={tone} className="flex min-h-14 items-center gap-3 py-1.5 text-sm text-ink">
              <Tile icon={icon} />
              <span className="min-w-0 flex-1">{text}</span>
              {update.canEdit ? <span className="shrink-0">{action}</span> : null}
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}
