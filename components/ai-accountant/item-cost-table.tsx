"use client";

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ClipboardPaste, PackageOpen, Search } from "lucide-react";
import { ChangedCostDialog, count, DiscardDialog, PasteDialog, ReplaceCostsDialog } from "@/components/ai-accountant/item-cost-dialogs";
import {
  checkEdit,
  fillFields,
  groupBy,
  itemLabel,
  leaveRow,
  parseCost,
  setFields,
  storedText,
  type ItemEdit,
  type ItemFields,
} from "@/components/ai-accountant/item-cost-edits";
import { forgetUnsavedNotice, saveItemCosts, tellUnsaved, unsavedRows, updateEdits, useItemCosts, type AppliesFrom } from "@/components/ai-accountant/item-cost-store";
import { Meter } from "@/components/ai-accountant/look";
import { td, th } from "@/components/ai-accountant/shared";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { SoldItem } from "@/modules/ai-accountant/items";

const nameKey = (item: SoldItem) => item.title.trim().toLowerCase();
const cell = cn(td, "max-md:block max-md:min-w-0 max-md:border-0 max-md:p-0");

function shorten(name: string) {
  return name.length > 60 ? `${name.slice(0, 60)}…` : name;
}

function Box({ label, title, value, error, note, className, ...input }: {
  label: string;
  title: string;
  value: string;
  error?: string;
  note?: string;
  className: string;
  disabled: boolean;
  inputMode: "decimal" | "numeric";
  placeholder?: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  "data-cost"?: true;
}) {
  const id = useId();
  const { onChange, ...rest } = input;
  return (
    <>
      <span aria-hidden className="mb-1 block text-xs text-muted md:hidden">
        {title}
      </span>
      <Input
        {...rest}
        aria-label={label}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || note ? id : undefined}
        autoComplete="off"
        className={cn("h-10 min-w-0 px-2.5 tabular-nums md:h-9", className)}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {error || note ? (
        <span id={id} className={cn("mt-1 block text-xs", error ? "text-error" : "text-muted")}>
          {error ?? note}
        </span>
      ) : null}
    </>
  );
}

/** Memoised, so typing in one row leaves the hundreds of others alone. */
const ItemRow = memo(function ItemRow({ item, edit, restored, hasVariants, readOnly, onEdit, onLeave, onSameCost }: {
  item: SoldItem;
  edit: ItemEdit | undefined;
  /** Its emptied cost was just put back. */
  restored: boolean;
  hasVariants: boolean;
  readOnly: boolean;
  onEdit: (item: SoldItem, fields: ItemFields) => void;
  onLeave: (item: SoldItem, costEmptied: boolean) => void;
  onSameCost: (item: SoldItem, cost: string) => void;
}) {
  const label = itemLabel(item);
  const shown = { ...storedText(item), ...edit };
  const errors = edit ? checkEdit(edit).errors : {};
  const cost = parseCost(shown.cost);
  const leave = () => onLeave(item, edit?.cost?.trim() === "" && item.unitCostPaise !== null);
  const box = (field: keyof ItemFields) => ({ value: shown[field], error: errors[field], disabled: readOnly, onBlur: leave, onChange: (value: string) => onEdit(item, { [field]: value }) });
  return (
    <tr className="max-md:grid max-md:grid-cols-[minmax(0,1.2fr)_minmax(0,0.9fr)_minmax(0,1.2fr)] max-md:gap-x-2 max-md:gap-y-3 max-md:rounded-xl max-md:border max-md:border-border max-md:bg-card max-md:p-3">
      <td className={cn(cell, "[overflow-wrap:anywhere] max-md:col-span-2 md:min-w-48")}>
        <span className="font-medium text-ink">{item.title.trim() || "Unnamed product"}</span>
        {item.variant?.trim() || item.sku?.trim() ? (
          <span className="block text-xs text-muted">{[item.variant?.trim(), item.sku?.trim() && `SKU ${item.sku.trim()}`].filter(Boolean).join(" · ")}</span>
        ) : null}
        {errors.item ? <span className="mt-1 block text-xs text-error">{errors.item}</span> : null}
      </td>
      <td className={cn(cell, "text-right tabular-nums")}>
        {item.orders}
        <span className="text-xs text-muted md:sr-only"> {item.orders === 1 ? "order" : "orders"}</span>
      </td>
      <td className={cell}>
        <Box
          {...box("cost")}
          data-cost
          title="Cost each (₹)"
          label={`Cost each for ${label}`}
          note={restored ? "A cost can be changed but not removed." : undefined}
          className="md:w-28"
          inputMode="decimal"
          placeholder="0.00"
        />
      </td>
      <td className={cell}>
        <Box {...box("rate")} title="GST %" label={`GST rate for ${label}`} className="md:w-20" inputMode="decimal" placeholder="%" />
      </td>
      <td className={cell}>
        <Box {...box("hsn")} title="HSN" label={`HSN for ${label}`} className="md:w-28" inputMode="numeric" />
      </td>
      {hasVariants && !readOnly && "value" in cost && cost.value !== null ? (
        <td className={cn(cell, "max-md:col-span-3 md:w-px md:whitespace-nowrap")}>
          <Button size="xs" variant="secondary" aria-label={`Same cost for all variants of ${label}`} onClick={() => onSameCost(item, shown.cost)}>
            Same cost for all variants
          </Button>
        </td>
      ) : (
        <td className={cn(cell, "max-md:hidden")} />
      )}
    </tr>
  );
});

/** Everything sold in the last 90 days with its cost, GST rate and HSN. `owner` is whose edits to show, `needsRates` whether a product without a rate has no GST. */
export function ItemCostTable({ owner, items, registered, needsRates, booksFrom, readOnly }: { owner: string; items: SoldItem[]; registered: boolean; needsRates: boolean; booksFrom?: string; readOnly: boolean }) {
  const client = useQueryClient();
  const table = useRef<HTMLTableSectionElement>(null);
  const { edits, saving, failure, appliesFrom } = useItemCosts(owner);
  const missing = useMemo(() => items.filter((item) => item.unitCostPaise === null).length, [items]);
  const missingRate = useMemo(() => items.filter((item) => item.rateBps === null).length, [items]);
  // A link opens the page with its own filter on, also when it is followed on this page.
  const linked = useSearchParams()?.get("missing") ?? null;
  const [opened, setOpened] = useState(linked);
  const [onlyMissing, setOnlyMissing] = useState(missing > 0 && linked !== "rate");
  const [onlyNoRate, setOnlyNoRate] = useState(linked === "rate");
  if (opened !== linked) {
    setOpened(linked);
    if (linked) {
      setOnlyMissing(linked !== "rate");
      setOnlyNoRate(linked === "rate");
    }
  }
  // A filter switches itself off when nothing is missing, but only the seller switches it on again.
  if (onlyMissing && !missing) setOnlyMissing(false);
  if (onlyNoRate && !missingRate) setOnlyNoRate(false);
  const noRate = onlyNoRate && needsRates;
  const filtering = onlyMissing || noRate;
  const [restored, setRestored] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [pasting, setPasting] = useState(false);
  const [asking, setAsking] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [sameCost, setSameCost] = useState<{ item: SoldItem; cost: string; empty: SoldItem[]; costed: SoldItem[] } | null>(null);

  // A product can drop out of the 90 days while its row has edits.
  const rows = useMemo(() => {
    const listed = new Set(items.map((item) => item.itemKey));
    const gone = Object.values(edits).flatMap((edit) => (listed.has(edit.item.itemKey) ? [] : [edit.item]));
    return gone.length ? [...items, ...gone] : items;
  }, [items, edits]);
  const byName = useMemo(() => groupBy(rows, nameKey), [rows]);
  const query = search.trim().toLowerCase();
  const visible = rows.filter(
    (item) =>
      (!filtering || (onlyMissing && item.unitCostPaise === null) || (noRate && item.rateBps === null) || edits[item.itemKey] || restored === item.itemKey) &&
      (!query || [item.title, item.variant, item.sku].some((text) => text?.toLowerCase().includes(query)))
  );

  const unsaved = useMemo(() => unsavedRows(edits), [edits]);
  const ready = unsaved.filter((row) => !Object.keys(row.errors).length);
  const toFix = unsaved.filter((row) => row.errors.cost || row.errors.rate || row.errors.hsn).length;
  const tooLong = unsaved.filter((row) => row.errors.item);
  const shown = new Set(visible.map((item) => item.itemKey));
  const hidden = unsaved.filter((row) => !shown.has(row.edit.item.itemKey)).length;
  const costed = new Map(items.map((item) => [item.itemKey, item.unitCostPaise !== null]));
  const newCosts = ready.filter((row) => row.changes.unitCostPaise !== undefined);
  const changedCosts = newCosts.filter((row) => costed.get(row.edit.item.itemKey) ?? row.edit.item.unitCostPaise !== null).length;

  const hasUnsaved = unsaved.length > 0;
  useEffect(() => {
    forgetUnsavedNotice();
    return () => tellUnsaved(owner);
  }, [owner]);

  const latest = useRef({ edits, byName });
  useEffect(() => {
    latest.current = { edits, byName };
  });
  const edit = useCallback(
    (item: SoldItem, fields: ItemFields) => {
      if (fields.cost !== undefined) setRestored(null);
      updateEdits(owner, (now) => setFields(now, item, fields));
    },
    [owner]
  );
  const leave = useCallback(
    (item: SoldItem, costEmptied: boolean) => {
      if (costEmptied) setRestored(item.itemKey);
      updateEdits(owner, (now) => leaveRow(now, item.itemKey));
    },
    [owner]
  );
  const fillCost = useCallback((targets: SoldItem[], cost: string) => updateEdits(owner, (now) => targets.reduce((next, item) => fillFields(next, item, { cost }), now)), [owner]);
  const askSameCost = useCallback(
    (item: SoldItem, cost: string) => {
      const costNow = (other: SoldItem) => (latest.current.edits[other.itemKey]?.cost ?? storedText(other).cost).trim();
      const others = (latest.current.byName.get(nameKey(item)) ?? []).filter((other) => other.itemKey !== item.itemKey);
      const wanted = parseCost(cost);
      const same = (text: string) => {
        const read = parseCost(text);
        return "value" in read && "value" in wanted && read.value === wanted.value;
      };
      const empty = others.filter((other) => !costNow(other));
      const different = others.filter((other) => costNow(other) && !same(costNow(other)));
      if (different.length) setSameCost({ item, cost, empty, costed: different });
      else fillCost(empty, cost);
    },
    [fillCost]
  );

  const startSave = (choice: AppliesFrom) => {
    setAsking(false);
    void saveItemCosts(client, owner, ready, choice);
  };

  const discard = () => {
    setDiscarding(false);
    updateEdits(owner, () => ({}));
  };

  const moveOnEnter = (event: KeyboardEvent<HTMLElement>) => {
    const box = event.target as HTMLElement;
    if (event.key !== "Enter" || event.nativeEvent.isComposing || !box.matches("input[data-cost]")) return;
    event.preventDefault();
    const boxes = [...table.current!.querySelectorAll<HTMLInputElement>("input[data-cost]")];
    const next = boxes[boxes.indexOf(box as HTMLInputElement) + 1];
    next?.focus();
    next?.select();
  };

  if (!rows.length) {
    return <EmptyState icon={PackageOpen} title="Nothing shipped in the last 90 days" description="Products appear here after you book parcels for them. Then you can add what each one costs you." />;
  }
  const withCost = items.length - missing;
  return (
    <div className={cn("space-y-4", (hasUnsaved || failure) && "pb-28")}>
      {items.length ? (
        <div className="acct-tint space-y-2 rounded-2xl border p-4">
          <p className="text-sm font-medium text-ink">
            {withCost} of {count(items.length, "product")} {items.length === 1 ? "has" : "have"} a cost
          </p>
          <Meter share={withCost / items.length} tone={missing ? undefined : "emerald"} className="h-2" />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="relative min-w-0 flex-1 basis-60 md:max-w-sm">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input type="search" aria-label="Search products" placeholder="Search by name or SKU" className="h-10 pl-9" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" aria-label="Missing cost" className="size-4 accent-brand" checked={onlyMissing} disabled={!missing} onChange={(event) => setOnlyMissing(event.target.checked)} />
          Missing cost <span className="tabular-nums text-muted">{missing}</span>
        </label>
        {needsRates ? (
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" aria-label="Missing GST rate" className="size-4 accent-brand" checked={onlyNoRate} disabled={!missingRate} onChange={(event) => setOnlyNoRate(event.target.checked)} />
            Missing GST rate <span className="tabular-nums text-muted">{missingRate}</span>
          </label>
        ) : null}
        <Button size="sm" variant="secondary" className="md:ml-auto" disabled={readOnly} onClick={() => setPasting(true)}>
          <ClipboardPaste /> Paste from Excel
        </Button>
      </div>
      {registered ? (
        <p className="text-xs text-muted">
          Past orders get your GST rate once, the default included. Later changes apply to new orders only, unless you apply them on the{" "}
          <Link href="/dashboard/ai-accountant/gst#rates" className="font-medium text-brand hover:underline">
            GST page
          </Link>
          .
        </p>
      ) : null}

      {visible.length ? (
        <div className="md:overflow-x-auto md:rounded-xl md:border md:border-border">
          <table className="acct-table w-full text-sm max-md:block">
            <thead className="max-md:sr-only">
              <tr>
                <th className={th}>Product</th>
                <th className={cn(th, "text-right")}>Orders in 90 days</th>
                <th className={th}>Cost each (₹)</th>
                <th className={th}>GST rate (%)</th>
                <th className={th}>HSN</th>
                <th className={th}>
                  <span className="sr-only">Variants</span>
                </th>
              </tr>
            </thead>
            <tbody ref={table} className="max-md:block max-md:space-y-3" onKeyDown={moveOnEnter}>
              {visible.map((item) => (
                <ItemRow
                  key={item.itemKey}
                  item={item}
                  edit={edits[item.itemKey]}
                  restored={restored === item.itemKey}
                  hasVariants={Boolean(nameKey(item)) && byName.get(nameKey(item))!.length > 1}
                  readOnly={readOnly}
                  onEdit={edit}
                  onLeave={leave}
                  onSameCost={askSameCost}
                />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="rounded-xl border border-border px-4 py-10 text-center text-sm text-muted">
          No product matches “{search.trim()}”{noRate ? (onlyMissing ? " among those with a cost or GST rate missing" : " among those with no GST rate") : onlyMissing ? " among those with costs missing" : ""}.
        </p>
      )}

      {hasUnsaved || failure ? (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 px-4 py-3 backdrop-blur lg:bottom-6 lg:left-auto lg:right-6 lg:max-w-xl lg:rounded-2xl lg:border lg:shadow-lg">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1 basis-48 space-y-0.5 text-sm [overflow-wrap:anywhere]">
              {failure ? (
                <p role="alert" className="text-error">
                  {failure}
                </p>
              ) : null}
              {hasUnsaved ? (
                <p role="status" className="text-ink">
                  {count(unsaved.length, "unsaved product")}
                  {hidden ? `, ${hidden} hidden by your search` : ""}
                </p>
              ) : null}
              {toFix ? <p className="text-muted">{count(toFix, "product needs fixing before it can be saved", "products need fixing before they can be saved")}</p> : null}
              {tooLong.length ? (
                <p className="text-muted">
                  Not saved: {tooLong.slice(0, 3).map((row) => shorten(itemLabel(row.edit.item))).join("; ")}
                  {tooLong.length > 3 ? ` and ${tooLong.length - 3} more` : ""}. The name is too long.
                </p>
              ) : null}
            </div>
            <div className="ml-auto flex gap-2">
              {hasUnsaved ? (
                <Button size="sm" variant="ghost" disabled={saving} onClick={() => (unsaved.length > 1 ? setDiscarding(true) : discard())}>
                  Discard changes
                </Button>
              ) : null}
              <Button size="sm" disabled={readOnly || saving || !ready.length} onClick={() => (changedCosts ? setAsking(true) : startSave("today"))}>
                {saving ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {discarding ? <DiscardDialog products={unsaved.length} onDiscard={discard} onClose={() => setDiscarding(false)} /> : null}
      {asking ? <ChangedCostDialog booksFrom={booksFrom} initial={appliesFrom} changed={changedCosts} first={newCosts.length - changedCosts} onSave={startSave} onClose={() => setAsking(false)} /> : null}
      {sameCost ? (
        <ReplaceCostsDialog
          name={sameCost.item.title.trim()}
          costed={sameCost.costed.length}
          empty={sameCost.empty.length}
          onFill={(replace) => {
            fillCost(replace ? [...sameCost.empty, ...sameCost.costed] : sameCost.empty, sameCost.cost);
            setSameCost(null);
          }}
          onClose={() => setSameCost(null)}
        />
      ) : null}
      {pasting ? (
        <PasteDialog
          items={rows}
          onFill={(fills) => {
            updateEdits(owner, (now) => fills.reduce((next, fill) => fillFields(next, fill.item, fill.fields), now));
            setPasting(false);
          }}
          onClose={() => setPasting(false)}
        />
      ) : null}
    </div>
  );
}
