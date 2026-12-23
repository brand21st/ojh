"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, type ApiError } from "@/lib/hooks/use-api";
import { cn } from "@/lib/utils";
import type { VariantGroupInput, VariantGroupRecord } from "@/modules/products/variant-options";
import type { ProductRecord } from "@/types/api";
import {
  MAX_OPTIONS,
  MAX_VARIANTS,
  addMissing,
  addOption,
  addValues,
  applyFirstPrice,
  buildPayload,
  canRemoveRow,
  editorFromGroup,
  editorFromProduct,
  isChanged,
  leavingProducts,
  listedRows,
  missingCombinations,
  moveProduct,
  removalEffects,
  removeOption,
  removeRow,
  removeValue,
  renameOption,
  renameValue,
  rowLabel,
  setDraft,
  updateRow,
  validateEditor,
  type EditorErrors,
  type EditorOption,
  type EditorRow,
  type EditorState,
  type RowField,
  type SavedProduct,
} from "./variant-editor-state";

const FIELD = "h-11 text-base sm:text-sm";
const SELECT = cn(
  FIELD,
  "w-full min-w-0 rounded-[var(--radius-input)] border border-border bg-card px-3 text-foreground shadow-sm focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30"
);
const ICON_BUTTON =
  "flex size-11 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-soft hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";
const ROW_COLUMNS = "sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_6rem_6rem_7.5rem_2.75rem] sm:gap-x-3";

const leavingText = (count: number) =>
  count === 1
    ? "This product stays in Inventory but leaves this group."
    : `These ${count} products stay in Inventory but leave this group.`;

const listText = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : items[0]);

type Notice = { text: string; items?: string[] };
type Confirmation = { title: string; notices: Notice[]; keep: string; action: string; run: () => void };

/** What a removal does to other rows, in the words the merchant is asked to agree to. */
function removalNotices(before: EditorState, after: EditorState): Notice[] {
  const { leaving, moving, lost } = removalEffects(before, after);
  const notices: Notice[] = [];
  if (moving.length === 1) notices.push({ text: `${moving[0].name} will become ${moving[0].label}.` });
  if (moving.length > 1) {
    notices.push({ text: `These ${moving.length} products will change:`, items: moving.map(({ name, label }) => `${name} will become ${label}`) });
  }
  if (lost.length) {
    notices.push({ text: `What you typed for ${lost.length > 3 ? `${lost.length} variants` : listText(lost)} will be lost.` });
  }
  if (leaving.length) notices.push({ text: leavingText(leaving.length), items: leaving.map(productText) });
  return notices;
}

const productText = (product: SavedProduct) => `${product.name} (${product.sku})`;

/** The save went through and only reading it back failed, so saving again would be wrong. */
function wasSaved(error: Error) {
  const [first] = (error as Partial<ApiError>).errors ?? [];
  return (first as { details?: { saved?: boolean } | null } | undefined)?.details?.saved === true;
}

/** Reads the product again, because the list it was opened from can be old. */
async function loadEditor(productId: string) {
  const product = await api<ProductRecord>(`/api/v1/products/${productId}`);
  if (!product.group) return editorFromProduct(product);
  return editorFromGroup(await api<VariantGroupRecord>(`/api/v1/inventory/variant-groups/${product.group.id}`), productId);
}

type VariantEditorDialogProps = {
  product: ProductRecord | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  /** The control that gets the focus back when this closes. */
  returnFocusId?: string;
};

export function VariantEditorDialog({ product, open, ...props }: VariantEditorDialogProps) {
  return open && product ? <VariantEditor key={product.id} product={product} {...props} /> : null;
}

function VariantEditor({
  product,
  onOpenChange,
  onSaved,
  returnFocusId,
}: Omit<VariantEditorDialogProps, "product" | "open"> & { product: ProductRecord }) {
  const loaded = useQuery({
    queryKey: ["variant-editor", product.id],
    queryFn: () => loadEditor(product.id),
    // Read once each time this opens: a refresh must not move the form while someone types.
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const initial = loaded.data ?? null;
  const [edited, setEdited] = useState<EditorState | null>(null);
  const state = edited ?? initial;
  const changed = Boolean(initial && state && isChanged(initial, state));

  const [attempted, setAttempted] = useState(false);
  const [notices, setNotices] = useState<Record<string, string | undefined>>({});
  const [announcement, setAnnouncement] = useState("");
  const [failure, setFailure] = useState<{ state: EditorState | null; message: string } | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const focusAfterConfirm = useRef<string | null>(null);

  const groupPath = `/api/v1/inventory/variant-groups${state?.groupId ? `/${state.groupId}` : ""}`;
  const fail = (error: Error) => setFailure({ state, message: error.message });
  const finish = () => {
    onSaved();
    onOpenChange(false);
  };
  const save = useMutation({
    mutationFn: (input: VariantGroupInput) =>
      api<VariantGroupRecord>(groupPath, { method: state?.groupId ? "PATCH" : "POST", body: JSON.stringify(input) }),
    onSuccess: () => {
      toast.success("Sizes and colours saved.");
      finish();
    },
    onError: (error) => {
      if (!wasSaved(error)) return fail(error);
      toast.warning(error.message);
      finish();
    },
  });
  const ungroup = useMutation({
    mutationFn: () => api(groupPath, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("Products ungrouped.");
      finish();
    },
    onError: fail,
  });
  const busy = save.isPending || ungroup.isPending;

  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  const errors = useMemo(() => (attempted && state ? validateEditor(state) : null), [attempted, state]);
  const rows = useMemo(() => (state ? listedRows(state) : []), [state]);
  const missing = useMemo(() => (state ? missingCombinations(state) : []), [state]);
  const leaving = useMemo(() => (state ? leavingProducts(state) : []), [state]);

  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  }, [state]);

  function focusSoon(id: string) {
    window.setTimeout(() => document.getElementById(id)?.focus(), 0);
  }

  function requestClose() {
    if (busy) return;
    if (!changed) {
      onOpenChange(false);
      return;
    }
    focusAfterConfirm.current = null;
    setConfirmation({
      title: "Discard your changes?",
      notices: [{ text: "What you typed here has not been saved." }],
      keep: "Keep editing",
      action: "Discard changes",
      run: () => onOpenChange(false),
    });
  }

  function requestUngroup() {
    if (!state || busy) return;
    focusAfterConfirm.current = null;
    const count = state.saved.length;
    setConfirmation({
      title: `Ungroup ${title}?`,
      notices: [
        {
          text:
            count === 1
              ? "This product stays in Inventory as a separate product, with its price and stock."
              : `These ${count} products stay in Inventory as separate products, with their prices and stock.`,
        },
        ...(changed ? [{ text: "Changes you made here will not be saved." }] : []),
      ],
      keep: "Cancel",
      action: "Ungroup",
      run: () => {
        setFailure(null);
        ungroup.mutate();
      },
    });
  }

  /** Applies a removal, asking first when products leave or change place, or typed text goes. */
  const applyRemoval = useCallback((after: EditorState, title: string, done: string, focusId: string, first: Notice[] = []) => {
    const before = latest.current;
    if (!before) return;
    const run = () => {
      setEdited(after);
      setAnnouncement(done);
    };
    const notices = [...first, ...removalNotices(before, after)];
    if (!notices.length) {
      run();
      window.setTimeout(() => document.getElementById(focusId)?.focus(), 0);
      return;
    }
    focusAfterConfirm.current = null;
    setConfirmation({
      title,
      notices,
      keep: "Cancel",
      action: "Remove",
      run: () => {
        focusAfterConfirm.current = focusId;
        run();
      },
    });
  }, []);

  const changeRow = useCallback((rowId: string, field: RowField, value: string) => {
    setEdited((current) => updateRow(current ?? latest.current!, rowId, { [field]: value }));
  }, []);

  const takeRowOff = useCallback(
    (rowId: string) => {
      const before = latest.current!;
      const listed = listedRows(before);
      const index = listed.findIndex((row) => row.id === rowId);
      const canFocus = (row: EditorRow) => row.id !== rowId && canRemoveRow(before, row);
      const neighbour = listed.slice(index).find(canFocus) ?? listed.slice(0, index).reverse().find(canFocus);
      const label = rowLabel(before, listed[index]);
      applyRemoval(
        removeRow(before, rowId),
        `Remove ${label}?`,
        `${label} removed.`,
        neighbour ? `variant-${neighbour.id}-remove` : "variant-count"
      );
    },
    [applyRemoval]
  );

  function submitValues(option: EditorOption, text: string) {
    if (!state) return;
    const texts = text.split(",").filter((item) => item.trim());
    if (!texts.length) return;
    const result = addValues(state, option.id, texts);
    setEdited(setDraft(result.state, option.id, result.rejected.join(", ")));
    setNotices((current) => ({ ...current, [option.id]: result.error }));
    const added = listedRows(result.state).length - rows.length;
    if (added > 0) setAnnouncement(`${added} variant${added === 1 ? "" : "s"} added.`);
    focusSoon(`variant-${option.id}-add`);
  }

  function submit() {
    if (!state || busy) return;
    setAttempted(true);
    setFailure(null);
    if (validateEditor(state)) {
      window.setTimeout(() => contentRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(), 0);
      return;
    }
    save.mutate(buildPayload(state));
  }

  const serverError = failure?.state === state ? failure?.message : undefined;
  const takenSku = /^The SKU ([\s\S]+) is already used by another product\.$/.exec(serverError ?? "")?.[1].toLowerCase();
  const problem = serverError ?? errors?.general ?? (errors ? "Some fields need a change before you can save." : null);
  const firstPriceReady = rows.length > 1 && rows[0].price.trim() !== "";
  const title = state?.name.trim() || product.name;

  return (
    <Dialog open onOpenChange={(next) => !next && requestClose()}>
      <DialogContent
        ref={contentRef}
        showCloseButton={false}
        className="flex max-w-4xl flex-col gap-0 overflow-hidden p-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:rounded-none max-sm:border-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          contentRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          const target = returnFocusId ? document.getElementById(returnFocusId) : null;
          if (!target) return;
          event.preventDefault();
          target.focus();
        }}
      >
        <DialogHeader className="flex-row items-start gap-3 border-b border-border py-3 pl-4 pr-2 sm:pl-6 sm:pr-4">
          <div className="min-w-0 flex-1 py-1">
            <DialogTitle>Sizes and colours</DialogTitle>
            <DialogDescription className="break-words">{title}</DialogDescription>
          </div>
          <button type="button" className={ICON_BUTTON} aria-label="Close" onClick={requestClose}>
            <X className="size-5" />
          </button>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
          {state ? (
            <fieldset disabled={busy} className="min-w-0 space-y-6">
              <legend className="sr-only">Sizes and colours of {title}</legend>
              <Field id="variant-group-name" label="Product name in your store" error={errors?.name}>
                {(field) => (
                  <Input
                    {...field}
                    className={FIELD}
                    maxLength={200}
                    value={state.name}
                    onChange={(event) => setEdited({ ...state, name: event.target.value })}
                  />
                )}
              </Field>

              <section aria-label="Options" className="space-y-3">
                {state.options.map((option, index) => (
                  <OptionFields
                    key={option.id}
                    option={option}
                    number={index + 1}
                    errors={errors?.options[option.id]}
                    notice={notices[option.id]}
                    onName={(name) => setEdited(renameOption(state, option.id, name))}
                    onDraft={(draft) => {
                      setEdited(setDraft(state, option.id, draft));
                      setNotices((current) => ({ ...current, [option.id]: undefined }));
                    }}
                    onAdd={(text) => submitValues(option, text)}
                    onRenameValue={(valueId, text) => setEdited(renameValue(state, option.id, valueId, text))}
                    onRemoveValue={(valueId, text) => {
                      const index = option.values.findIndex((value) => value.id === valueId);
                      const neighbour = option.values[index + 1] ?? option.values[index - 1];
                      applyRemoval(
                        removeValue(state, option.id, valueId),
                        `Remove ${text}?`,
                        `${text} removed.`,
                        neighbour ? `variant-${neighbour.id}-remove` : `variant-${option.id}-add`
                      );
                    }}
                    onRemove={
                      state.options.length > 1
                        ? () => {
                            const name = option.name.trim() || `Option ${index + 1}`;
                            const values = option.values.map((value) => value.text.trim()).filter(Boolean);
                            applyRemoval(
                              removeOption(state, option.id),
                              `Remove ${name}?`,
                              `${name} removed.`,
                              "variant-add-option",
                              values.length
                                ? [{ text: `${values.length > 6 ? `Its ${values.length} values` : listText(values)} will be removed.` }]
                                : []
                            );
                          }
                        : undefined
                    }
                  />
                ))}
                <div className="flex flex-wrap justify-between gap-2">
                  {state.options.length < MAX_OPTIONS ? (
                    <Button
                      id="variant-add-option"
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        const next = addOption(state);
                        setEdited(next);
                        focusSoon(`variant-${next.options[next.options.length - 1].id}-name`);
                      }}
                    >
                      <Plus /> Add option
                    </Button>
                  ) : null}
                  {state.groupId ? <Button type="button" variant="ghost" className="ml-auto" onClick={requestUngroup}>Ungroup</Button> : null}
                </div>
              </section>

              <section aria-label="Variants" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 id="variant-count" tabIndex={-1} className="text-sm font-semibold text-ink outline-none">
                    {rows.length} variant{rows.length === 1 ? "" : "s"}
                  </h3>
                  {rows.length > 1 ? (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!firstPriceReady}
                      onClick={() => {
                        setEdited(applyFirstPrice(state));
                        setAnnouncement("The first price is now on every variant.");
                      }}
                    >
                      Apply first price to all
                    </Button>
                  ) : null}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  {rows.length > 1 ? (
                    <ProductPlace
                      state={state}
                      rows={rows}
                      openedId={product.id}
                      onMove={(productId, rowId) => {
                        const next = moveProduct(state, productId, rowId);
                        const name = state.saved.find((item) => item.productId === productId)?.name;
                        const row = next.rows.find((item) => item.productId === productId);
                        setEdited(next);
                        if (row) setAnnouncement(`${name} is now ${rowLabel(next, row)}.`);
                      }}
                    />
                  ) : null}
                  {missing.length ? (
                    <MissingCombinations
                      missing={missing}
                      full={rows.length >= MAX_VARIANTS}
                      onAdd={(key, label) => {
                        setEdited(addMissing(state, key));
                        setAnnouncement(`${label} added.`);
                        focusSoon(missing.length > 1 ? "variant-missing" : "variant-count");
                      }}
                    />
                  ) : null}
                </div>

                {leaving.length ? (
                  <div className="rounded-xl border border-border bg-surface-soft px-3 py-2 text-sm">
                    <p>{leavingText(leaving.length)}</p>
                    <TextList items={leaving.map(productText)} />
                  </div>
                ) : null}

                <div>
                  <div aria-hidden className={cn("sticky -top-4 z-10 hidden border-b border-border bg-card py-2 text-xs font-medium text-muted sm:grid", ROW_COLUMNS)}>
                    <span>Variant</span><span>SKU</span><span>Price</span><span>MRP</span><span>Stock</span>
                  </div>
                  {rows.map((row) => (
                    <VariantRow
                      key={row.id}
                      row={row}
                      label={rowLabel(state, row) || "No sizes or colours yet"}
                      own={row.productId === product.id}
                      removable={canRemoveRow(state, row)}
                      errors={errors?.rows[row.id]}
                      skuTaken={takenSku !== undefined && row.sku.trim().toLowerCase() === takenSku ? serverError : undefined}
                      onChange={changeRow}
                      onRemove={takeRowOff}
                    />
                  ))}
                </div>
              </section>
            </fieldset>
          ) : loaded.isError ? (
            <div role="alert" className="space-y-3 py-8 text-center text-sm">
              <p>{loaded.error.message}</p>
              <Button type="button" variant="secondary" onClick={() => void loaded.refetch()}>Try again</Button>
            </div>
          ) : (
            <div role="status" aria-label="Loading sizes and colours" className="h-64 animate-pulse rounded-lg bg-surface-soft motion-reduce:animate-none" />
          )}
        </div>

        <div className="border-t border-border px-4 py-3 sm:px-6">
          {problem ? <p role="alert" className="mb-3 break-words text-sm text-error">{problem}</p> : null}
          <DialogFooter className="flex-row justify-end">
            <Button type="button" variant="ghost" disabled={busy} onClick={requestClose}>Cancel</Button>
            {state ? (
              <Button type="button" disabled={busy} onClick={submit}>
                {save.isPending ? "Saving…" : `Save ${rows.length} variant${rows.length === 1 ? "" : "s"}`}
              </Button>
            ) : null}
          </DialogFooter>
          <p role="status" className="sr-only">{announcement}</p>
        </div>

        <Dialog open={confirmation !== null} onOpenChange={(next) => !next && setConfirmation(null)}>
          <DialogContent
            showCloseButton={false}
            onCloseAutoFocus={(event) => {
              const target = focusAfterConfirm.current ? document.getElementById(focusAfterConfirm.current) : null;
              if (!target) return;
              event.preventDefault();
              target.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle className="break-words">{confirmation?.title}</DialogTitle>
              <DialogDescription asChild>
                <div className="space-y-2">
                  {confirmation?.notices.map((notice) => (
                    <div key={notice.text} className="break-words">
                      <p>{notice.text}</p>
                      {notice.items ? <TextList items={notice.items} /> : null}
                    </div>
                  ))}
                </div>
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setConfirmation(null)}>{confirmation?.keep}</Button>
              <Button
                type="button"
                className="bg-red-600 hover:bg-red-700"
                onClick={() => {
                  confirmation?.run();
                  setConfirmation(null);
                }}
              >
                {confirmation?.action}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}

function TextList({ items }: { items: string[] }) {
  return (
    <ul className="mt-1 max-h-40 list-disc space-y-1 overflow-y-auto pl-5 text-sm">
      {items.map((item) => <li key={item} className="break-words">{item}</li>)}
    </ul>
  );
}

/** Which combination a saved product is. With several saved products, the merchant picks one first. */
function ProductPlace({
  state,
  rows,
  openedId,
  onMove,
}: {
  state: EditorState;
  rows: EditorRow[];
  openedId: string;
  onMove: (productId: string, rowId: string) => void;
}) {
  const [picked, setPicked] = useState(openedId);
  const products = state.saved.filter((product) => rows.some((row) => row.productId === product.productId));
  const product = products.find((item) => item.productId === picked) ?? products[0];
  if (!product) return null;
  const several = products.length > 1;
  const text = (item: SavedProduct) => `${item.name}${item.productId === openedId ? " (this product)" : ""}`;
  return (
    <div className="min-w-0 space-y-2">
      {several ? (
        <div>
          <Label htmlFor="variant-product">Product to move</Label>
          <select id="variant-product" className={cn(SELECT, "mt-1")} value={product.productId} onChange={(event) => setPicked(event.target.value)}>
            {products.map((item) => <option key={item.productId} value={item.productId}>{text(item)}</option>)}
          </select>
        </div>
      ) : null}
      <div>
        <Label htmlFor="variant-own" className="break-words">{several ? "Combination" : `${text(product)} is`}</Label>
        <select
          id="variant-own"
          className={cn(SELECT, "mt-1")}
          value={rows.find((row) => row.productId === product.productId)!.id}
          onChange={(event) => onMove(product.productId, event.target.value)}
        >
          {rows.map((row) => <option key={row.id} value={row.id}>{rowLabel(state, row)}</option>)}
        </select>
      </div>
    </div>
  );
}

function Field({
  id,
  label,
  error,
  labelClassName,
  className,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  labelClassName?: string;
  className?: string;
  children: (field: { id: string; "aria-invalid": true | undefined; "aria-describedby": string | undefined }) => ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <Label htmlFor={id} className={cn("mb-1 block", labelClassName)}>{label}</Label>
      {children({ id, "aria-invalid": error ? true : undefined, "aria-describedby": error ? `${id}-error` : undefined })}
      {error ? <p id={`${id}-error`} className="mt-1 break-words text-xs text-error">{error}</p> : null}
    </div>
  );
}

function OptionFields({
  option,
  number,
  errors,
  notice,
  onName,
  onDraft,
  onAdd,
  onRenameValue,
  onRemoveValue,
  onRemove,
}: {
  option: EditorOption;
  number: number;
  errors?: EditorErrors["options"][string];
  notice?: string;
  onName: (name: string) => void;
  onDraft: (draft: string) => void;
  onAdd: (text: string) => void;
  onRenameValue: (valueId: string, text: string) => void;
  onRemoveValue: (valueId: string, text: string) => void;
  onRemove?: () => void;
}) {
  const id = `variant-${option.id}`;
  const name = option.name.trim() || `Option ${number}`;
  const message = errors?.values ?? errors?.draft ?? notice;
  const messageId = message ? `${id}-values-message` : undefined;
  return (
    <fieldset className="min-w-0 rounded-xl border border-border p-3">
      <legend className="sr-only">Option {number}</legend>
      <div className="grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <div className="flex items-start gap-1">
          <Field id={`${id}-name`} label={`Option ${number}`} error={errors?.name} className="flex-1">
            {(field) => (
              <Input {...field} className={FIELD} maxLength={30} placeholder="Such as Size" value={option.name} onChange={(event) => onName(event.target.value)} />
            )}
          </Field>
          {onRemove ? (
            <button type="button" className={cn(ICON_BUTTON, "mt-[1.125rem]")} aria-label={`Remove option ${name}`} onClick={onRemove}>
              <X className="size-4" />
            </button>
          ) : null}
        </div>
        <div className="min-w-0">
          <p className="mb-1 text-sm font-medium leading-none">Values</p>
          <div className="flex flex-wrap gap-2">
            {option.values.map((value, index) => {
              const invalid = errors?.valueIds.includes(value.id);
              return (
                <span
                  key={value.id}
                  className={cn(
                    "inline-flex h-11 max-w-full items-center rounded-[var(--radius-input)] border border-border bg-surface-soft focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/30",
                    invalid && "border-error"
                  )}
                >
                  <input
                    className="h-full min-w-0 bg-transparent pl-3 text-base outline-none sm:text-sm"
                    style={{ width: `calc(${Math.max(2, value.text.length + 1)}ch + 0.75rem)` }}
                    maxLength={60}
                    aria-label={`${name} value ${index + 1}`}
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? messageId : undefined}
                    value={value.text}
                    onChange={(event) => onRenameValue(value.id, event.target.value)}
                  />
                  <button
                    id={`variant-${value.id}-remove`}
                    type="button"
                    className={ICON_BUTTON}
                    aria-label={`Remove ${value.text.trim() || `value ${index + 1}`}`}
                    onClick={() => onRemoveValue(value.id, value.text.trim() || `value ${index + 1}`)}
                  >
                    <X className="size-4" />
                  </button>
                </span>
              );
            })}
            <span className="flex w-full gap-2 sm:w-64">
              <Input
                id={`${id}-add`}
                className={cn(FIELD, "min-w-0 flex-1")}
                aria-label={`Add a value to ${name}`}
                aria-invalid={errors?.draft || (errors?.values && !errors.valueIds.length) ? true : undefined}
                aria-describedby={messageId}
                placeholder={option.values.length ? "Add a value" : "S, M, L"}
                value={option.draft}
                onChange={(event) => onDraft(event.target.value)}
                onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  onAdd(option.draft);
                }}
              />
              <Button type="button" variant="secondary" aria-label={`Add to ${name}`} onClick={() => onAdd(option.draft)}>
                <Plus /> Add
              </Button>
            </span>
          </div>
          {message ? <p id={messageId} role="status" className="mt-1 break-words text-xs text-error">{message}</p> : null}
        </div>
      </div>
    </fieldset>
  );
}

function MissingCombinations({
  missing,
  full,
  onAdd,
}: {
  missing: Array<{ key: string; label: string }>;
  full: boolean;
  onAdd: (key: string, label: string) => void;
}) {
  const [picked, setPicked] = useState("");
  const choice = missing.find((item) => item.key === picked) ?? missing[0];
  return (
    <div className="min-w-0">
      <Label htmlFor="variant-missing">Add a missing combination</Label>
      <div className="mt-1 flex gap-2">
        <select id="variant-missing" className={SELECT} value={choice.key} onChange={(event) => setPicked(event.target.value)}>
          {missing.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </select>
        <Button type="button" variant="secondary" aria-label="Add combination" disabled={full} onClick={() => onAdd(choice.key, choice.label)}>
          <Plus /> Add
        </Button>
      </div>
      {full ? <p className="mt-1 text-xs text-muted">You have {MAX_VARIANTS} variants, which is the most. Remove one to add another.</p> : null}
    </div>
  );
}

const VariantRow = memo(function VariantRow({
  row,
  label,
  own,
  removable,
  errors,
  skuTaken,
  onChange,
  onRemove,
}: {
  row: EditorRow;
  label: string;
  own: boolean;
  removable: boolean;
  errors?: EditorErrors["rows"][string];
  skuTaken?: string;
  onChange: (rowId: string, field: RowField, value: string) => void;
  onRemove: (rowId: string) => void;
}) {
  const id = `variant-${row.id}`;
  const input = (field: RowField, text: string, className: string, error?: string) => (
    <Field id={`${id}-${field}`} label={text} error={error} className={className} labelClassName="text-xs sm:sr-only">
      {(props) => (
        <Input
          {...props}
          className={cn(FIELD, field !== "sku" && "px-2.5 tabular-nums")}
          inputMode={field === "sku" ? undefined : field === "stock" ? "numeric" : "decimal"}
          maxLength={field === "sku" ? 64 : undefined}
          autoComplete="off"
          value={row[field]}
          onChange={(event) => onChange(row.id, field, event.target.value)}
        />
      )}
    </Field>
  );
  return (
    <div role="group" aria-labelledby={`${id}-label`} className={cn("relative grid grid-cols-3 gap-2 border-b border-border py-3", ROW_COLUMNS)}>
      <p id={`${id}-label`} className="col-span-3 flex min-h-11 min-w-0 flex-col justify-center break-words pr-12 text-sm font-medium text-ink sm:col-span-1 sm:self-start sm:pr-0">
        {label}
        {own ? <span className="text-xs font-normal text-muted">(this product)</span> : null}
      </p>
      {input("sku", "SKU", "col-span-3 sm:col-span-1", errors?.sku ?? skuTaken)}
      {input("price", "Price", "", errors?.price)}
      {input("compareAtPrice", "MRP", "", errors?.compareAtPrice)}
      {row.productId ? (
        <div className="min-w-0">
          <p className="mb-1 text-xs font-medium leading-none sm:sr-only">Stock</p>
          <p className="flex h-11 items-center text-sm tabular-nums">{row.stock}</p>
          <p className="text-xs text-muted">Change stock from Adjust stock.</p>
        </div>
      ) : (
        input("stock", "Stock", "", errors?.stock)
      )}
      {removable ? (
        <button id={`${id}-remove`} type="button" className={cn(ICON_BUTTON, "absolute right-0 top-3 sm:static")} aria-label={`Remove ${label}`} onClick={() => onRemove(row.id)}>
          <X className="size-4" />
        </button>
      ) : null}
    </div>
  );
});
