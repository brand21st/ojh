"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DEFAULT_DELIVERY, parseDeliveryForm, quoteDelivery, type DeliveryForm, type DeliverySettings } from "@/modules/storefront/delivery";
import { formatStorePrice } from "@/modules/storefront/pricing";
import { useCanEditStore, useStorefrontSave } from "./use-store-builder";

const FIELDS: Array<{ name: keyof DeliveryForm; label: string; optional?: boolean; hint: string }> = [
  { name: "charge", label: "Delivery charge", hint: "Added to every order. Use 0 to deliver free." },
  { name: "freeAbove", label: "Free delivery above", optional: true, hint: "Item total after coupons. Leave empty for no free delivery." },
  { name: "codFee", label: "Extra COD fee", hint: "Added to every COD order, even when delivery is free." },
];
const EXAMPLE_GOODS = 500;

function toForm(delivery: DeliverySettings): DeliveryForm {
  return { charge: String(delivery.charge), freeAbove: delivery.freeAbove === null ? "" : String(delivery.freeAbove), codFee: String(delivery.codFee) };
}

function example(delivery: DeliverySettings) {
  const quote = quoteDelivery(delivery, { goodsTotal: EXAMPLE_GOODS, preference: "COD" });
  const parts = [`${formatStorePrice(EXAMPLE_GOODS)} items`, quote.charge ? `${formatStorePrice(quote.charge)} delivery` : "free delivery"];
  if (quote.codFee) parts.push(`${formatStorePrice(quote.codFee)} COD fee`);
  return `A ${formatStorePrice(EXAMPLE_GOODS)} COD order costs the shopper ${formatStorePrice(EXAMPLE_GOODS + quote.total)} (${parts.join(" + ")}).`;
}

export function DeliveryPanel({ delivery = DEFAULT_DELIVERY }: { delivery?: DeliverySettings }) {
  const { canWrite } = useCanEditStore();
  const save = useStorefrontSave();
  const [draft, setDraft] = useState<DeliveryForm | null>(null);
  const form = draft ?? toForm(delivery);
  const { value, errors } = parseDeliveryForm(form);
  const dirty = !value || FIELDS.some(({ name }) => value[name] !== delivery[name]);

  return (
    <section id="delivery" aria-labelledby="delivery-title" className="scroll-mt-20 rounded-xl border border-border bg-card p-4">
      <h2 id="delivery-title" className="text-sm font-semibold">Delivery charges</h2>
      <p className="mt-0.5 text-xs text-muted">What shoppers pay for delivery on your store. Changes apply to new orders right away.</p>
      <form
        noValidate
        className="mt-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canWrite || !value || !dirty || save.isPending) return;
          save.mutate({ delivery: value }, { onSuccess: () => { setDraft(null); toast.success("Delivery charges saved."); } });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-3">
          {FIELDS.map(({ name, label, optional, hint }) => {
            const id = `store-delivery-${name}`;
            const error = errors[name];
            return (
              <div key={name} className="min-w-0">
                <Label htmlFor={id}>{label}{optional ? <span className="font-normal text-muted"> (optional)</span> : null}</Label>
                <div className="relative mt-1">
                  <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted" aria-hidden>₹</span>
                  <Input
                    id={id}
                    className="min-w-0 pl-7 tabular-nums"
                    inputMode="decimal"
                    autoComplete="off"
                    maxLength={12}
                    value={form[name]}
                    disabled={!canWrite || save.isPending}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `${id}-error ${id}-hint` : `${id}-hint`}
                    onChange={(event) => setDraft({ ...form, [name]: event.target.value })}
                  />
                </div>
                {error ? <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-red-600">{error}</p> : null}
                <p id={`${id}-hint`} className="mt-1 text-xs text-muted">{hint}</p>
              </div>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 basis-60 rounded-lg bg-surface-soft px-3 py-2 text-xs">
            <span className="font-medium">Example: </span>
            {value ? example(value) : "fix the amounts above to see one."}
          </p>
          {canWrite ? (
            <Button type="submit" disabled={!value || !dirty || save.isPending}>
              {save.isPending ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Save
            </Button>
          ) : null}
        </div>
      </form>
    </section>
  );
}
