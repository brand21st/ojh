"use client";

import { useMemo, useState, type ReactNode } from "react";
import { itemLabel } from "@/components/ai-accountant/item-cost-edits";
import { matchPaste, type PasteResult } from "@/components/ai-accountant/item-cost-paste";
import type { AppliesFrom } from "@/components/ai-accountant/item-cost-store";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatDate } from "@/lib/format";
import type { SoldItem } from "@/modules/ai-accountant/items";

export function count(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** Asked once per save, when it changes costs that are already stored. `booksFrom` is not known while the status loads. */
export function ChangedCostDialog({ booksFrom, changed, first, initial, onSave, onClose }: { booksFrom?: string; changed: number; first: number; initial: AppliesFrom; onSave: (appliesFrom: AppliesFrom) => void; onClose: () => void }) {
  const [appliesFrom, setAppliesFrom] = useState(initial);
  const choice = (value: AppliesFrom, title: string, detail: string) => (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 has-[:checked]:border-brand has-[:checked]:bg-surface-soft">
      <input type="radio" name="applies-from" className="mt-1 accent-brand" checked={appliesFrom === value} onChange={() => setAppliesFrom(value)} />
      <span>
        <span className="block text-sm font-medium text-ink">{title}</span> <span className="block text-sm text-muted">{detail}</span>
      </span>
    </label>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Which orders should use the new cost?</DialogTitle>
          <DialogDescription>You are changing the cost of {count(changed, "product")}.</DialogDescription>
        </DialogHeader>
        <fieldset className="space-y-2">
          <legend className="sr-only">Which orders should use the new cost?</legend>
          {choice("today", "From today", "Orders booked from today use the new cost. Older orders keep the old one.")}
          {choice("start", "Fix past orders too", `The new cost also counts for orders booked from ${booksFrom ? formatDate(booksFrom) : "the start of your books"}, so past profit changes. Orders already returned keep the old cost.`)}
        </fieldset>
        {first ? <p className="text-sm text-muted">{count(first, "product gets its first cost", "products get their first cost")}. A first cost always covers all past orders.</p> : null}
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onSave(appliesFrom)}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Asked before "Same cost for all variants" replaces costs. */
export function ReplaceCostsDialog({ name, costed, empty, onFill, onClose }: { name: string; costed: number; empty: number; onFill: (replace: boolean) => void; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Replace other costs?</DialogTitle>
          <DialogDescription>
            {count(costed, "other variant already has a different cost", "other variants already have a different cost")} for {name}.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {empty ? (
            <Button variant="secondary" onClick={() => onFill(false)}>
              Only fill empty costs
            </Button>
          ) : null}
          <Button onClick={() => onFill(true)}>Replace {count(costed, "cost")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DiscardDialog({ products, onDiscard, onClose }: { products: number; onDiscard: () => void; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Discard changes to {count(products, "product")}?</DialogTitle>
          <DialogDescription>What you typed or pasted since the last save will be lost.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            Keep changes
          </Button>
          <Button onClick={onDiscard}>Discard</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Lines({ title, children }: { title: string; children: ReactNode[] }) {
  if (!children.length) return null;
  return (
    <section>
      <h3 className="text-xs font-medium text-muted">{title}</h3>
      <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto [overflow-wrap:anywhere] rounded-xl border border-border px-3 py-2 text-xs text-ink">{children}</ul>
    </section>
  );
}

/** Reads a copied sheet and shows what each line would fill. Nothing is saved here. */
export function PasteDialog({ items, onFill, onClose }: { items: SoldItem[]; onFill: (fills: PasteResult["fills"]) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const result = useMemo(() => matchPaste(text, items), [text, items]);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Paste from Excel</DialogTitle>
          <DialogDescription>One product per line: name or SKU, cost, GST %, HSN. A name fills all its variants. An empty cell changes nothing.</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-3">
          <Label htmlFor="paste-costs">Copied lines</Label>
          <Textarea id="paste-costs" rows={5} value={text} onChange={(event) => setText(event.target.value)} placeholder={"Cotton tee, 180, 5, 6109\nMUG-01, 95, 18, 6912"} />
          <Lines title={`${count(result.unmatched.length, "line")} matched no product shipped in the last 90 days`}>
            {result.unmatched.map((row) => (
              <li key={row.line}>
                Line {row.line}: {row.name}
              </li>
            ))}
          </Lines>
          <Lines title={`${count(result.invalid.length, "line")} cannot be used`}>
            {result.invalid.map((row) => (
              <li key={row.line}>
                Line {row.line}: {row.name ? `${row.name}. ` : ""}
                {row.reason}
              </li>
            ))}
          </Lines>
          <Lines title="Please check">
            {result.notes.map((note) => (
              <li key={note.line}>
                Line {note.line}: {note.text}
              </li>
            ))}
          </Lines>
          <Lines title="Listed more than once. The later value is used.">
            {result.replaced.map((row) => (
              <li key={`${row.line}-${row.by}`}>
                Line {row.by} changes values from line {row.line} for {count(row.products, "product")}.
              </li>
            ))}
          </Lines>
          <Lines title={`${count(result.matched.length, "line")} matched`}>
            {result.matched.map((row) => (
              <li key={row.line}>
                Line {row.line}: {row.items.length === 1 ? itemLabel(row.items[0]!) : `${row.name} (${row.items.length} products)`}
                <span className="text-muted">
                  {row.fields.cost ? ` · ₹${row.fields.cost}` : ""}
                  {row.fields.rate ? ` · GST ${row.fields.rate}%` : ""}
                  {row.fields.hsn ? ` · HSN ${row.fields.hsn}` : ""}
                </span>
              </li>
            ))}
          </Lines>
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!result.fills.length} onClick={() => onFill(result.fills)}>
            Fill {count(result.fills.length, "product")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
