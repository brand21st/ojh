import type { ReactNode } from "react";
import type { BooksUpdate } from "@/components/ai-accountant/overview/books-update";
import { TextLink, countOf } from "@/components/ai-accountant/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { Overview } from "@/modules/ai-accountant/overview";

const BASE = "/dashboard/ai-accountant";

/** What makes the figures wrong or incomplete, biggest effect first. Shows nothing when nothing is left. */
export function TodoList({ overview, update }: { overview: Overview; update: BooksUpdate }) {
  const { gst, cod, todo } = overview;
  const items: Array<{ text: string; action: ReactNode }> = [];
  const add = (text: string, label: string, href: string) => items.push({ text, action: <TextLink href={href}>{label}</TextLink> });

  if (update.phase === "failed") {
    items.push({
      text: "Update your books: the last update failed",
      action: (
        <Button size="sm" variant="link" className="h-10 text-sm" onClick={update.ask}>
          Try again
        </Button>
      ),
    });
  }
  if (gst.registered === null) add("Tell us if you have a GSTIN", "Open settings", `${BASE}/settings#gst`);
  else if (gst.registered && update.status?.gst.gstin === null) add("Add your GSTIN", "Open settings", `${BASE}/settings#gst`);
  if (todo.itemsMissingCost) {
    add(`Add costs for ${countOf(todo.itemsMissingCost, "product")} (covers ${countOf(todo.ordersCovered, "order")})`, "Add costs", `${BASE}/products`);
  }
  if (cod.needsReview) {
    add(`${countOf(cod.needsReview, "COD payment is", "COD payments are")} short or ${cod.needsReview === 1 ? "doesn’t" : "don’t"} match`, "Review", `${BASE}/cod`);
  }
  // Rates only matter to a seller who is registered.
  if (gst.registered && todo.itemsMissingRate) add(`Add a GST rate for ${countOf(todo.itemsMissingRate, "product")}`, "Add rates", `${BASE}/products`);

  if (!items.length) return null;
  return (
    <section aria-labelledby="todo-heading" className="space-y-2">
      <h2 id="todo-heading" className="text-sm font-semibold text-ink">
        To do
      </h2>
      <Card>
        <ul className="divide-y divide-border px-4">
          {items.map(({ text, action }) => (
            <li key={text} className="flex min-h-12 items-center justify-between gap-3 py-1 text-sm text-ink">
              <span>{text}</span>
              {update.canEdit ? <span className="shrink-0">{action}</span> : null}
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}
