"use client";

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ClipboardPaste, PackageOpen, Search } from "lucide-react";
import { ChangedCostDialog, count, PasteDialog, ReplaceCostsDialog, type AppliesFrom } from "@/components/ai-accountant/item-cost-dialogs";
import {
  checkEdit,
  dropSaved,
  fillFields,
  groupBy,
  isUnsaved,
  itemLabel,
  leaveRow,
  parseCost,
  savedItem,
  setFields,
  storedText,
  toPayload,
  type Edits,
  type ItemChanges,
  type ItemEdit,
  type ItemFields,
} from "@/components/ai-accountant/item-cost-edits";
import { td, th } from "@/components/ai-accountant/shared";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import type { SoldItem } from "@/modules/ai-accountant/items";

export const ITEMS_URL = "/api/v1/ai-accountant/items";
export const ITEMS_KEY = ["ai-accountant", "items"];
/** saveItemsSchema takes no more in one call. */
const SAVE_AT_ONCE = 500;

type ToSave = { edit: ItemEdit; changes: ItemChanges };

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
const ItemRow = memo(function ItemRow({ item, edit, hasVariants, readOnly, onEdit, onLeave, onSameCost }: {
  item: SoldItem;
  edit: ItemEdit | undefined;
  hasVariants: boolean;
  readOnly: boolean;
  onEdit: (item: SoldItem, fields: ItemFields) => void;
  onLeave: (key: string) => void;
  onSameCost: (item: SoldItem, cost: string) => void;
}) {
  const [restored, setRestored] = useState(false);
  const label = itemLabel(item);
  const shown = { ...storedText(item), ...edit };
  const errors = edit ? checkEdit(edit).errors : {};
  const cost = parseCost(shown.cost);
  const leave = () => onLeave(item.itemKey);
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
          note={restored && edit?.cost === undefined ? "A cost can be changed but not removed." : undefined}
          className="md:w-28"
          inputMode="decimal"
          placeholder="0.00"
          onChange={(value) => {
            setRestored(false);
            onEdit(item, { cost: value });
          }}
          onBlur={() => {
            if (edit?.cost?.trim() === "" && item.unitCostPaise !== null) setRestored(true);
            leave();
          }}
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

/** Everything sold in the last 90 days with its cost, GST rate and HSN. Edits stay here until they are saved. */
export function ItemCostTable({ items, readOnly }: { items: SoldItem[]; readOnly: boolean }) {
  const client = useQueryClient();
  const table = useRef<HTMLTableSectionElement>(null);
  const [edits, setEdits] = useState<Edits>({});
  const [onlyMissing, setOnlyMissing] = useState(true);
  const [search, setSearch] = useState("");
  const [pasting, setPasting] = useState(false);
  const [asking, setAsking] = useState(false);
  const [sameCost, setSameCost] = useState<{ item: SoldItem; cost: string; empty: SoldItem[]; costed: SoldItem[] } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  // A product can drop out of the 90 days while its row has edits.
  const rows = useMemo(() => {
    const listed = new Set(items.map((item) => item.itemKey));
    const gone = Object.values(edits).flatMap((edit) => (listed.has(edit.item.itemKey) ? [] : [edit.item]));
    return gone.length ? [...items, ...gone] : items;
  }, [items, edits]);
  const byName = useMemo(() => groupBy(rows, nameKey), [rows]);
  const missing = useMemo(() => items.filter((item) => item.unitCostPaise === null).length, [items]);
  const filtering = onlyMissing && missing > 0;
  const query = search.trim().toLowerCase();
  const visible = rows.filter(
    (item) =>
      (!filtering || item.unitCostPaise === null || edits[item.itemKey]) &&
      (!query || [item.title, item.variant, item.sku].some((text) => text?.toLowerCase().includes(query)))
  );

  const checked = useMemo(() => Object.values(edits).map((edit) => ({ edit, ...checkEdit(edit) })), [edits]);
  const unsaved = checked.filter(isUnsaved);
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
    if (!hasUnsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsaved]);

  const latest = useRef({ edits, byName });
  useEffect(() => {
    latest.current = { edits, byName };
  });
  const edit = useCallback((item: SoldItem, fields: ItemFields) => setEdits((now) => setFields(now, item, fields)), []);
  const leave = useCallback((key: string) => setEdits((now) => leaveRow(now, key)), []);
  const fillCost = useCallback((targets: SoldItem[], cost: string) => {
    setEdits((now) => targets.reduce((next, item) => fillFields(next, item, { cost }), now));
  }, []);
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

  const save = useMutation({
    /** Sends the rows in parts. Each part that is saved leaves the edits, so a retry sends only the rest. */
    mutationFn: async ({ rows: toSave, appliesFrom }: { rows: ToSave[]; appliesFrom: AppliesFrom }) => {
      let saved = 0;
      try {
        for (; saved < toSave.length; saved += SAVE_AT_ONCE) {
          const part = toSave.slice(saved, saved + SAVE_AT_ONCE);
          await api(ITEMS_URL, { method: "POST", body: JSON.stringify({ items: part.map((row) => toPayload(row.edit, row.changes)), appliesFrom }) });
          const changes = new Map(part.map((row) => [row.edit.item.itemKey, row.changes]));
          client.setQueryData<{ items: SoldItem[] }>(ITEMS_KEY, (now) =>
            now && { ...now, items: now.items.map((item) => (changes.has(item.itemKey) ? savedItem(item, changes.get(item.itemKey)!) : item)) }
          );
          setEdits((now) => part.reduce((next, row) => dropSaved(next, row.edit.item.itemKey, row.edit, savedItem(row.edit.item, row.changes)), now));
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : "Could not save your products. Please try again.";
        throw new Error(saved ? `Saved ${saved} of ${toSave.length} products. The rest are still here. ${reason}` : reason);
      }
    },
    onMutate: () => setFailure(null),
    onSuccess: () => toast.success("Saved. Your books are updating."),
    onError: (error: Error) => setFailure(error.message),
    onSettled: () => {
      // Not awaited: the save is done, and the list may take a while.
      void client.invalidateQueries({ queryKey: ["ai-accountant"] });
    },
  });
  const startSave = (appliesFrom: AppliesFrom) => {
    setAsking(false);
    save.mutate({ rows: ready, appliesFrom });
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
  return (
    <div className={cn("space-y-4", (hasUnsaved || failure) && "pb-28")}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="relative min-w-0 flex-1 basis-60 md:max-w-sm">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input type="search" aria-label="Search products" placeholder="Search by name or SKU" className="h-10 pl-9" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" aria-label="Missing cost" className="size-4 accent-brand" checked={filtering} disabled={!missing} onChange={(event) => setOnlyMissing(event.target.checked)} />
          Missing cost <span className="tabular-nums text-muted">{missing}</span>
        </label>
        <Button size="sm" variant="secondary" className="md:ml-auto" disabled={readOnly} onClick={() => setPasting(true)}>
          <ClipboardPaste /> Paste from Excel
        </Button>
      </div>

      {visible.length ? (
        <div className="md:overflow-x-auto md:rounded-xl md:border md:border-border">
          <table className="w-full text-sm max-md:block">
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
          No product matches “{search.trim()}”{filtering ? " among those with costs missing" : ""}.
        </p>
      )}

      {hasUnsaved || failure ? (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 px-4 py-3 backdrop-blur lg:bottom-6 lg:left-auto lg:right-6 lg:max-w-xl lg:rounded-2xl lg:border lg:shadow-lg">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0 space-y-0.5 text-sm [overflow-wrap:anywhere]">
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
            <Button size="sm" disabled={readOnly || save.isPending || !ready.length} onClick={() => (changedCosts ? setAsking(true) : startSave("today"))}>
              {save.isPending ? "Saving…" : "Save changes"}
            </Button>
          </div>
        </div>
      ) : null}

      {asking ? <ChangedCostDialog changed={changedCosts} first={newCosts.length - changedCosts} onSave={startSave} onClose={() => setAsking(false)} /> : null}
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
            setEdits((now) => fills.reduce((next, fill) => fillFields(next, fill.item, fill.fields), now));
            setPasting(false);
          }}
          onClose={() => setPasting(false)}
        />
      ) : null}
    </div>
  );
}
