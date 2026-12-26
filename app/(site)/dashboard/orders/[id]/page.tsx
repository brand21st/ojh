"use client";

import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Truck } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/dashboard/page-header";
import { LineItemThumb } from "@/components/dashboard/line-item-thumb";
import { TariffEstimateCard } from "@/components/orders/tariff-estimate-card";
import { OnlinePaymentCard } from "@/components/orders/online-payment-card";
import { ServiceToggle } from "@/components/dashboard/service-toggle";
import { WhatsAppLogo } from "@/components/brand/whatsapp-logo";
import { orderStatusBadgeValue, orderVisibleStatus, StatusBadge } from "@/components/dashboard/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import {
  addressLine,
  canFulfillOrder,
  customerName,
  customerPhone,
  lineItemImageUrl,
  lineItems,
  orderNumber,
  shopifyPendingBookingBlocked,
} from "@/lib/dashboard/records";
import { formatCurrency, formatDate, formatWeightGrams } from "@/lib/format";
import { savedOrderCodBreakdown } from "@/modules/orders/extra-cod";
import { PlanLock } from "@/components/billing/plan-lock";
import { InvoiceActions } from "@/components/invoices/invoice-actions";
import { EditShippingAddressDialog } from "@/components/orders/edit-shipping-address-dialog";
import { PinWarningNote, usePinWarnings } from "@/components/orders/pin-warning";
import { AddressReviewPanel } from "@/components/orders/address-review-panel";
import { api, bookingConflictDetails, isUnknownBookingConflict } from "@/lib/hooks/use-api";
import { isIndiaPostBookingInFlight } from "@/modules/india-post/booking-status";
import { usePlanEntitlements } from "@/lib/hooks/use-plan-entitlements";
import { orderDeliveryLines } from "@/modules/orders/delivery-lines";
import { FEATURE } from "@/modules/billing/entitlements";
import type { LineItem, OrderRecord, ShipmentRecord } from "@/types/api";

const WEIGHT_EDIT_STATUSES = new Set(["DRAFT", "QUEUED", "FAILED", "CANCELLED"]);

function positiveNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

/** Fields that should recalculate the tariff. Estimate timestamps are excluded so a saved quote cannot restart itself. */
function tariffOrderRevision(record: OrderRecord) {
  const shipments = (record as OrderRecord & { shipments?: Array<Record<string, unknown>> }).shipments ?? [];
  return JSON.stringify({
    pincode: record.shippingAddress?.pincode ?? null,
    service: record.indiaPostService ?? record.india_post_service ?? null,
    payment: record.paymentStatus ?? record.payment_status ?? null,
    cod: record.codAmount ?? record.cod_amount ?? null,
    parcelMode: record.parcelWeightMode ?? record.parcel_weight_mode ?? null,
    parcelGrams: record.parcelWeightGrams ?? record.parcel_weight_grams ?? null,
    lines: lineItems(record).map((item, index) => [
      item.id ?? index,
      item.quantity,
      item.weightGrams ?? item.weight_grams ?? null,
      Boolean(item.weight_edited),
    ]),
    parcels: shipments.map((row) => [
      row.id ?? null,
      row.weight_grams ?? null,
      row.length_cm ?? null,
      row.width_cm ?? null,
      row.height_cm ?? null,
      row.service_code ?? null,
    ]),
  });
}

function savedCodKey(record: OrderRecord | undefined) {
  if (!record) return "";
  return JSON.stringify({
    mode: record.codAmountMode ?? record.cod_amount_mode ?? "auto",
    amount: record.codAmount ?? record.cod_amount ?? null,
    paid: record.amountPaid ?? record.amount_paid ?? null,
    extra: record.extraCodCharge ?? record.extra_cod_charge ?? null,
    total: record.totalAmount ?? record.total_amount ?? null,
  });
}

function savedWeightKey(record: OrderRecord | undefined) {
  if (!record) return "";
  return JSON.stringify({
    mode: record.parcelWeightMode ?? record.parcel_weight_mode ?? null,
    grams: record.parcelWeightGrams ?? record.parcel_weight_grams ?? null,
    lines: lineItems(record).map((item, index) => [
      item.id ?? index,
      item.weightGrams ?? item.weight_grams ?? null,
      Boolean(item.weight_edited),
    ]),
  });
}

export default function OrderDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const entitlements = usePlanEntitlements();
  const invoicesLocked = !entitlements.loading && !entitlements.allows(FEATURE.invoices);
  const [weightMode, setWeightMode] = useState<"auto" | "manual">("auto");
  const [itemModes, setItemModes] = useState<Record<string, "auto" | "manual">>({});
  const [draftWeights, setDraftWeights] = useState<Record<string, string>>({});
  const [manualBox, setManualBox] = useState("");
  const [addressOpen, setAddressOpen] = useState(false);
  const [codMode, setCodMode] = useState<"auto" | "manual">("auto");
  const [draftCod, setDraftCod] = useState("");
  const orderRecord = useRef<OrderRecord | undefined>(undefined);

  const order = useQuery({
    queryKey: ["order", params.id],
    queryFn: () => api<OrderRecord>(`/api/v1/orders/${params.id}`),
    enabled: Boolean(params.id),
    staleTime: 30_000,
    refetchInterval: (current) => {
      const status = String(current.state.data?.status ?? "").toUpperCase();
      return status === "PROCESSING" ? 3_000 : false;
    },
  });

  const shipments = useQuery({
    queryKey: ["shipments", { orderId: params.id }],
    queryFn: () =>
      api<{ items?: ShipmentRecord[] }>(`/api/v1/shipments?orderId=${params.id}`),
    enabled: Boolean(params.id),
    staleTime: 30_000,
    refetchInterval: (current) => {
      const rows = current.state.data?.items ?? [];
      return rows.some((row) => isIndiaPostBookingInFlight(row.status)) ? 3_000 : false;
    },
  });

  const pinWarnings = usePinWarnings(order.data ? [order.data] : []);

  const confirmShopify = useMutation({
    mutationFn: (paymentType: "PREPAID" | "COD") =>
      api(`/api/v1/orders/${params.id}/shopify-payment`, {
        method: "POST",
        body: JSON.stringify({ paymentType }),
      }),
    onSuccess: () => {
      toast.success("Shopify payment confirmed.");
      queryClient.invalidateQueries({ queryKey: ["order", params.id] });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const ship = useMutation({
    mutationFn: () =>
      api("/api/v1/shipments", {
        method: "POST",
        body: JSON.stringify({ orderIds: [params.id] }),
      }),
    onSuccess: () => {
      toast.success("Shipment queued.");
      queryClient.invalidateQueries({ queryKey: ["order", params.id] });
      queryClient.invalidateQueries({ queryKey: ["shipments"] });
      queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: async (error: Error) => {
      const details = bookingConflictDetails(error);
      if (isUnknownBookingConflict(error) && details?.shipmentId) {
        try {
          const forced = await api<{ message?: string }>(`/api/v1/shipments/${details.shipmentId}/force-book`, {
            method: "POST",
            body: JSON.stringify({ confirm: true }),
          });
          toast.success(forced.message || "Force book scheduled with the same barcode.");
          queryClient.invalidateQueries({ queryKey: ["order", params.id] });
          queryClient.invalidateQueries({ queryKey: ["shipments"] });
        } catch (forceError) {
          toast.error(forceError instanceof Error ? forceError.message : "Force book could not be started.");
        }
        return;
      }
      if (details?.shipmentId) {
        const shipmentId = details.shipmentId;
        toast.error(error.message, {
          action: { label: "Open shipment", onClick: () => router.push(`/dashboard/shipments/${shipmentId}`) },
        });
        return;
      }
      toast.error(error.message);
    },
  });

  orderRecord.current = order.data;
  const weightKey = savedWeightKey(order.data);
  const codKey = savedCodKey(order.data);

  useEffect(() => {
    const record = orderRecord.current;
    if (!record || !weightKey) return;
    const timer = window.setTimeout(() => {
      const next: Record<string, string> = {};
      const modes: Record<string, "auto" | "manual"> = {};
      lineItems(record).forEach((item, index) => {
        const key = item.id ?? String(index);
        const grams = Number(item.weightGrams ?? item.weight_grams);
        next[key] = Number.isFinite(grams) && grams > 0 ? String(Math.round(grams)) : "";
        modes[key] = item.weight_edited ? "manual" : "auto";
      });
      setDraftWeights(next);
      setItemModes(modes);
      const savedMode = record.parcelWeightMode ?? record.parcel_weight_mode;
      setWeightMode(savedMode === "manual" ? "manual" : "auto");
      const box = Number(record.parcelWeightGrams ?? record.parcel_weight_grams);
      setManualBox(Number.isFinite(box) && box > 0 ? String(Math.round(box)) : "");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [weightKey]);

  useEffect(() => {
    const record = orderRecord.current;
    if (!record || !codKey) return;
    const timer = window.setTimeout(() => {
      const savedMode = record.codAmountMode ?? record.cod_amount_mode;
      setCodMode(savedMode === "manual" ? "manual" : "auto");
      setDraftCod(String(savedOrderCodBreakdown(record).finalCodAmount));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [codKey]);

  const saveWeights = useMutation({
    mutationFn: (body: {
      parcelWeightMode: "auto" | "manual";
      parcelWeightGrams?: number;
      lineItems: Array<{ id: string; weightGrams: number; weightMode: "auto" | "manual" }>;
    }) =>
      api(`/api/v1/orders/${params.id}/weights`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      toast.success("Weight saved.");
      queryClient.invalidateQueries({ queryKey: ["order", params.id] });
      queryClient.invalidateQueries({ queryKey: ["shipments"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const saveCod = useMutation({
    mutationFn: (body: { mode: "auto" | "manual"; codAmount?: number }) =>
      api(`/api/v1/orders/${params.id}/cod`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      toast.success("Remaining COD saved.");
      queryClient.invalidateQueries({ queryKey: ["order", params.id] });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      queryClient.invalidateQueries({ queryKey: ["shipments"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (order.isLoading) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <Skeleton className="h-9 w-48" />
          <Skeleton className="h-8 w-28" />
        </div>
        <div className="grid gap-3 lg:grid-cols-3">
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </div>
        <Skeleton className="h-56 w-full" />
      </div>
    );
  }

  if (order.isError || !order.data) {
    return (
      <EmptyState
        icon={Truck}
        title="Order not found"
        description={order.error instanceof Error ? order.error.message : "This order is unavailable."}
        action={
          <Link href="/dashboard/orders">
            <Button variant="secondary" size="sm">Back to orders</Button>
          </Link>
        }
      />
    );
  }

  const record = order.data;
  const codBreakdown = savedOrderCodBreakdown(record);
  const showExtraCod = codBreakdown.extraCodCharge > 0;
  const shopifyNeedsPayment = shopifyPendingBookingBlocked(record);
  const items = lineItems(record);
  const related = shipments.data?.items ?? [];
  const weightsLocked = related.some(
    (shipment) => !WEIGHT_EDIT_STATUSES.has(String(shipment.status ?? "").toUpperCase())
  );
  const draftItemGrams = (item: LineItem, index: number) => {
    const raw = draftWeights[item.id ?? String(index)];
    const grams = raw == null || raw === "" ? 0 : Number(raw);
    return Number.isFinite(grams) && grams > 0 ? grams : 0;
  };
  const autoBoxWeight = items.reduce(
    (sum, item, index) => sum + draftItemGrams(item, index) * (Number(item.quantity) || 0),
    0
  );

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-10 -mx-1 flex flex-wrap items-center justify-between gap-3 bg-background/90 px-1 py-2 backdrop-blur-sm">
        <PageHeader
          className="min-w-0 flex-1"
          title={orderNumber(record)}
          description={`Created ${formatDate(record.createdAt ?? record.created_at, true)}`}
          icon={
            <Link
              href="/dashboard/orders"
              className="flex size-9 items-center justify-center rounded-xl border border-border bg-card text-muted transition-colors hover:bg-surface-soft hover:text-ink"
              aria-label="Back to orders"
            >
              <ArrowLeft className="size-4" />
            </Link>
          }
          actions={
            <Button
              type="button"
              size="sm"
              onClick={() => ship.mutate()}
              disabled={ship.isPending || !canFulfillOrder(record) || shopifyNeedsPayment}
            >
              <Truck className="size-4" />
              Ship order
            </Button>
          }
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <Card>
          <CardHeader className="p-4">
            <CardTitle>Status</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 p-4 pt-0 text-sm">
            <Row label="Order" value={<StatusBadge value={orderStatusBadgeValue(orderVisibleStatus(record))} />} />
            <Row
              label="Payment"
              value={
                <div className="flex flex-col items-end gap-2">
                  <StatusBadge value={record.paymentStatus ?? record.payment_status} />
                  {shopifyNeedsPayment ? (
                    <div className="flex flex-wrap justify-end gap-1">
                      <p className="w-full text-right text-xs text-muted">
                        Confirm India Post collection: Prepaid means no COD
                        collect on delivery (not proof Shopify captured funds).
                        COD means India Post collects the order total.
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={confirmShopify.isPending}
                        onClick={() => confirmShopify.mutate("PREPAID")}
                      >
                        Confirm prepaid
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={confirmShopify.isPending}
                        onClick={() => confirmShopify.mutate("COD")}
                      >
                        Confirm COD
                      </Button>
                    </div>
                  ) : null}
                </div>
              }
            />
            <Row
              label="Fulfillment"
              value={<StatusBadge value={record.fulfillmentStatus ?? record.fulfillment_status} />}
            />
            <Row
              label="Source"
              value={
                (record.sourceLabel ?? record.source) === "WHATSAPP" ? (
                  <span className="inline-flex items-center gap-2">
                    <WhatsAppLogo />
                    WhatsApp Order
                  </span>
                ) : (
                  <StatusBadge value={record.sourceLabel ?? record.source} />
                )
              }
            />
            {orderDeliveryLines(record).map((line) => (
              <Row key={line.label} label={line.label} value={formatCurrency(line.amount, record.currency)} />
            ))}
            <Row
              label={showExtraCod ? "Product / base amount" : "Total"}
              value={formatCurrency(codBreakdown.baseOrderAmount, record.currency)}
            />
            <Row
              label="Amount received"
              value={formatCurrency(record.amountPaid ?? record.amount_paid, record.currency)}
            />
            {showExtraCod ? (
              <Row
                label="Extra COD charge"
                value={formatCurrency(codBreakdown.extraCodCharge, record.currency)}
              />
            ) : null}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted">{showExtraCod ? "Final COD amount" : "Remaining / COD"}</span>
                <ServiceToggle
                  label="Remaining COD mode"
                  value={codMode}
                  disabled={weightsLocked || saveCod.isPending}
                  options={[
                    { value: "auto", label: "Auto", title: "Follow the Shopify or WooCommerce remaining amount" },
                    { value: "manual", label: "Manual", title: "Type the amount India Post collects on delivery" },
                  ]}
                  onChange={(value) => {
                    const next = value === "manual" ? "manual" : "auto";
                    setCodMode(next);
                    if (next === "manual" && !draftCod) {
                      setDraftCod(String(codBreakdown.finalCodAmount));
                    }
                  }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {codMode === "manual" ? (
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    aria-label="Remaining COD amount"
                    disabled={weightsLocked || saveCod.isPending}
                    className="h-8 w-28"
                    value={draftCod}
                    onChange={(event) => setDraftCod(event.target.value)}
                  />
                ) : (
                  <span>{formatCurrency(codBreakdown.finalCodAmount, record.currency)}</span>
                )}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={weightsLocked || saveCod.isPending}
                  onClick={() => {
                    if (codMode === "manual") {
                      const amount = Number(draftCod);
                      if (!Number.isFinite(amount) || amount < 0) {
                        toast.error("Enter the remaining COD amount.");
                        return;
                      }
                      saveCod.mutate({ mode: "manual", codAmount: amount });
                      return;
                    }
                    saveCod.mutate({ mode: "auto" });
                  }}
                >
                  Save
                </Button>
              </div>
              {weightsLocked ? (
                <p className="text-right text-xs text-muted">Remaining COD is locked after India Post booking.</p>
              ) : null}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="p-4">
            <CardTitle>Customer</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1.5 p-4 pt-0 text-sm">
            <p className="font-medium text-ink">{customerName(record)}</p>
            <p className="text-muted">{customerPhone(record) || "—"}</p>
            <p className="text-muted">{record.customer?.email ?? "—"}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-start justify-between gap-2 p-4">
            <CardTitle>Shipping address</CardTitle>
            {weightsLocked ? null : (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto px-0 font-medium"
                onClick={() => setAddressOpen(true)}
              >
                Edit address
              </Button>
            )}
          </CardHeader>
          <CardContent className="p-4 pt-0 text-sm text-muted">
            {addressLine(record.shippingAddress)}
            <PinWarningNote message={pinWarnings.get(record.id)} className="mt-2" />
            <AddressReviewPanel
              orderId={record.id}
              address={record.shippingAddress}
              locked={weightsLocked}
              onSaved={() => {
                queryClient.invalidateQueries({ queryKey: ["order", params.id] });
                queryClient.invalidateQueries({ queryKey: ["orders"] });
              }}
            />
            {weightsLocked ? (
              <p className="mt-2 text-xs">Address is locked after India Post booking.</p>
            ) : null}
          </CardContent>
        </Card>
      </div>
      <OnlinePaymentCard orderId={record.id} customerName={customerName(record)} />
      <EditShippingAddressDialog
        open={addressOpen}
        onOpenChange={setAddressOpen}
        orderId={record.id}
        address={record.shippingAddress}
        onSaved={() => {
          queryClient.invalidateQueries({ queryKey: ["order", params.id] });
          queryClient.invalidateQueries({ queryKey: ["orders"] });
        }}
      />

      <Card>
        <CardHeader className="p-4">
          <CardTitle>Line items</CardTitle>
        </CardHeader>
        <CardContent className="p-4 pt-0">
          {items.length === 0 ? (
            <p className="text-sm text-muted">No line items on this order.</p>
          ) : (
            <div>
              <div className="space-y-3 md:hidden">
                {items.map((item, index) => (
                  <div key={item.id ?? index} className="rounded-xl border border-border p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-2">
                        <LineItemThumb title={item.title} imageUrl={lineItemImageUrl(item)} />
                        <p className="font-medium">{item.title}</p>
                      </div>
                      <p className="text-sm tabular-nums">{formatCurrency(item.unitPrice ?? item.unit_price, record.currency)}</p>
                    </div>
                    <p className="text-xs text-muted">Qty {item.quantity} · {item.sku || "No SKU"}</p>
                    <div className="mt-2 space-y-2">
                      <ServiceToggle
                        label={`Item weight mode for ${item.title}`}
                        value={itemModes[item.id ?? String(index)] ?? "auto"}
                        disabled={weightsLocked}
                        options={[
                          { value: "auto", label: "Auto", title: "Use the product weight" },
                          { value: "manual", label: "Manual", title: "Type this product weight" },
                        ]}
                        onChange={(value) => {
                          const key = item.id ?? String(index);
                          const next = value === "manual" ? "manual" : "auto";
                          setItemModes((current) => ({ ...current, [key]: next }));
                        }}
                      />
                      {(itemModes[item.id ?? String(index)] ?? "auto") === "manual" ? (
                        <Input
                          type="number"
                          min={0}
                          step={1}
                          aria-label={`Item weight for ${item.title}`}
                          disabled={weightsLocked}
                          className="h-8 w-24"
                          value={draftWeights[item.id ?? String(index)] ?? ""}
                          onChange={(event) => {
                            const key = item.id ?? String(index);
                            setDraftWeights((current) => ({ ...current, [key]: event.target.value }));
                          }}
                        />
                      ) : (
                        <p className="text-sm text-ink">
                          {draftItemGrams(item, index) > 0 ? formatWeightGrams(draftItemGrams(item, index)) : "—"}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-muted">
                    <th className="pb-2">Item</th>
                    <th className="pb-2">SKU</th>
                    <th className="pb-2">Qty</th>
                    <th className="pb-2">Item weight (g)</th>
                    <th className="pb-2">Price</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, index) => (
                    <tr key={item.id ?? index} className="border-t border-border">
                      <td className="py-2 font-medium">
                        <div className="flex items-center gap-2">
                          <LineItemThumb title={item.title} imageUrl={lineItemImageUrl(item)} className="size-10" />
                          <span>{item.title}</span>
                        </div>
                      </td>
                      <td className="py-2 text-muted">{item.sku || "—"}</td>
                      <td className="py-2">{item.quantity}</td>
                      <td className="py-2">
                        <div className="flex flex-col items-start gap-2">
                          <ServiceToggle
                            label={`Item weight mode for ${item.title}`}
                            value={itemModes[item.id ?? String(index)] ?? "auto"}
                            disabled={weightsLocked}
                            options={[
                              { value: "auto", label: "Auto", title: "Use the product weight" },
                              { value: "manual", label: "Manual", title: "Type this product weight" },
                            ]}
                            onChange={(value) => {
                              const key = item.id ?? String(index);
                              const next = value === "manual" ? "manual" : "auto";
                              setItemModes((current) => ({ ...current, [key]: next }));
                            }}
                          />
                          {(itemModes[item.id ?? String(index)] ?? "auto") === "manual" ? (
                            <Input
                              type="number"
                              min={0}
                              step={1}
                              aria-label={`Item weight for ${item.title}`}
                              disabled={weightsLocked}
                              className="h-8 w-24"
                              value={draftWeights[item.id ?? String(index)] ?? ""}
                              onChange={(event) => {
                                const key = item.id ?? String(index);
                                setDraftWeights((current) => ({ ...current, [key]: event.target.value }));
                              }}
                            />
                          ) : (
                            <p className="text-sm text-ink">
                              {draftItemGrams(item, index) > 0 ? formatWeightGrams(draftItemGrams(item, index)) : "—"}
                            </p>
                          )}
                        </div>
                      </td>
                      <td className="py-2">
                        {formatCurrency(item.unitPrice ?? item.unit_price, record.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <div className="mt-3 flex flex-wrap items-end justify-between gap-4 border-t border-border pt-3">
                <div className="space-y-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted">Box weight</p>
                  <ServiceToggle
                    label="Box weight mode"
                    value={weightMode}
                    disabled={weightsLocked}
                    options={[
                      { value: "auto", label: "Auto", title: "Sum of item weights" },
                      { value: "manual", label: "Manual", title: "Type the parcel weight India Post books" },
                    ]}
                    onChange={(value) => {
                      const next = value === "manual" ? "manual" : "auto";
                      setWeightMode(next);
                      if (next === "manual" && !manualBox && autoBoxWeight > 0) {
                        setManualBox(String(Math.round(autoBoxWeight)));
                      }
                    }}
                  />
                  {weightMode === "auto" ? (
                    <p className="text-sm text-ink">{autoBoxWeight > 0 ? formatWeightGrams(autoBoxWeight) : "—"}</p>
                  ) : (
                    <Input
                      type="number"
                      min={1}
                      step={1}
                      aria-label="Box weight in grams"
                      disabled={weightsLocked}
                      className="h-9 w-28"
                      value={manualBox}
                      onChange={(event) => setManualBox(event.target.value)}
                    />
                  )}
                  <p className="text-xs text-muted">India Post uses this box weight for the tariff.</p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={weightsLocked || saveWeights.isPending || items.some((item) => !item.id)}
                  onClick={() => {
                    if (weightMode === "manual" && !(Number(manualBox) >= 1)) {
                      toast.error("Enter the box weight in grams.");
                      return;
                    }
                    saveWeights.mutate({
                      parcelWeightMode: weightMode,
                      parcelWeightGrams: weightMode === "manual" ? Math.round(Number(manualBox)) : undefined,
                      lineItems: items.flatMap((item, index) =>
                        item.id
                          ? [
                              {
                                id: item.id,
                                weightGrams: Math.max(0, Math.round(draftItemGrams(item, index))),
                                weightMode: itemModes[item.id] ?? "auto",
                              },
                            ]
                          : []
                      ),
                    });
                  }}
                >
                  Save weight
                </Button>
              </div>
              {weightsLocked ? (
                <p className="mt-3 text-sm text-muted">Weight is locked after India Post booking.</p>
              ) : null}
            </div>
          )}
          <TariffEstimateCard orderId={params.id} revision={tariffOrderRevision(record)} draftRevision={JSON.stringify([draftWeights, manualBox, weightMode, itemModes])} draft={{ weightGrams: weightMode === "manual" ? positiveNumber(manualBox) : items.length && items.every((item, index) => draftItemGrams(item, index) > 0) ? positiveNumber(autoBoxWeight) : undefined }} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="p-4">
          <CardTitle>Invoice</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 p-4 pt-0">
          {record.invoice ? <StatusBadge value={record.invoice.status} /> : null}
          <PlanLock locked={invoicesLocked} feature={FEATURE.invoices} compact>
            <InvoiceActions
              invoice={record.invoice}
              onRetry={() =>
                record.invoice &&
                api(`/api/v1/invoices/${record.invoice.id}/retry`, { method: "POST" }).then(() => {
                  toast.success("Invoice retry queued.");
                  queryClient.invalidateQueries({ queryKey: ["order", params.id] });
                }).catch((error: Error) => toast.error(error.message))
              }
            />
          </PlanLock>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="p-4">
          <CardTitle>Shipments</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 p-4 pt-0">
          {related.length === 0 ? (
            <p className="text-sm text-muted">No shipments have been created for this order.</p>
          ) : (
            related.map((shipment) => (
              <Link
                key={shipment.id}
                href={`/dashboard/shipments/${shipment.id}`}
                className="flex items-center justify-between rounded-xl border border-border px-3 py-2.5 transition-colors duration-150 hover:bg-surface-soft"
              >
                <span className="font-medium">
                  {shipment.trackingNumber ?? shipment.tracking_number ?? shipment.barcode ?? shipment.id}
                </span>
                <StatusBadge value={shipment.status} />
              </Link>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span>{value}</span>
    </div>
  );
}
