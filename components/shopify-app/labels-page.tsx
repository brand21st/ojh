"use client";

import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { errorMessage, useShopifyApi, useShopifyDownload } from "@/components/shopify-app/api";
import { showToast, useAppNavigate } from "@/components/shopify-app/app-bridge";
import { formatDate, type BadgeTone } from "@/components/shopify-app/format";
import type { LabelList, LabelRow } from "@/components/shopify-app/types";
import { EmptyState, ErrorBanner, StatusBadge } from "@/components/shopify-app/ui";

const PAGE_SIZE = 25;

export type LabelsView = "to-print" | "printed" | "all";

const VIEWS: Array<{ id: LabelsView; label: string }> = [
  { id: "to-print", label: "Not downloaded" },
  { id: "printed", label: "Downloaded" },
  { id: "all", label: "All" },
];

/** Query string for GET labels; "Not downloaded" is what still needs printing. */
export function labelsQuery(view: LabelsView, search: string, page: number) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (view === "to-print") params.set("downloaded", "no");
  if (view === "printed") params.set("downloaded", "yes");
  if (search.trim()) params.set("q", search.trim());
  return `labels?${params.toString()}`;
}

/** Whether a shipment's India Post label can be downloaded, and the badge to show for it. */
export function labelRowState(row: LabelRow): { ready: boolean; label: string; tone: BadgeTone } {
  const status = String(row.barcodeStatus ?? "").toUpperCase();
  if (status === "FAILED") return { ready: false, label: "Label failed", tone: "critical" };
  if (!row.indiaPostLabelId || (status && status !== "READY")) {
    return { ready: false, label: "Waiting for India Post", tone: "caution" };
  }
  if (row.downloadedAt) return { ready: true, label: "Downloaded", tone: "neutral" };
  return { ready: true, label: "Ready", tone: "success" };
}

type FileKind = "label" | "slip";

function useDebounced(value: string, ms = 350) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

export function ShopifyLabelsPage() {
  const api = useShopifyApi();
  const download = useShopifyDownload();
  const navigate = useAppNavigate();
  const [view, setView] = useState<LabelsView>("to-print");
  const [searchInput, setSearchInput] = useState("");
  const search = useDebounced(searchInput);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const labels = useQuery({
    queryKey: ["labels", view, search, page],
    queryFn: () => api<LabelList>(labelsQuery(view, search, page)),
    placeholderData: keepPreviousData,
  });

  function resetView() {
    setPage(1);
    setSelected(new Set());
  }

  const items = useMemo(() => labels.data?.items ?? [], [labels.data]);
  const ready = items.filter((row) => labelRowState(row).ready);
  const allSelected = ready.length > 0 && ready.every((row) => selected.has(row.indiaPostLabelId as string));
  const total = labels.data?.total ?? 0;

  const one = useMutation({
    mutationFn: ({ row, kind }: { row: LabelRow; kind: FileKind }) => {
      const id = row.indiaPostLabelId as string;
      const name = row.barcode || row.orderNumber || row.shipmentId;
      return kind === "label"
        ? download(`labels/${id}/india-post`, `india-post-${name}.pdf`, { method: "POST", markDownloaded: true })
        : download(`labels/${id}/shipping-slip`, `shipping-slip-${name}.pdf`, { markDownloaded: true });
    },
    onSuccess: (name) => {
      setError(null);
      showToast(`Downloaded ${name}`);
      void labels.refetch();
    },
    onError: (caught) => setError(errorMessage(caught, "Couldn't download this label.")),
  });

  const bulk = useMutation({
    mutationFn: (ids: string[]) =>
      download("labels/bulk-download", "shipping-slips.pdf", { method: "POST", body: { ids }, markDownloaded: true }),
    onSuccess: () => {
      setError(null);
      showToast(`Downloaded ${selected.size} shipping ${selected.size === 1 ? "slip" : "slips"}`);
      setSelected(new Set());
      void labels.refetch();
    },
    onError: (caught) => setError(errorMessage(caught, "Couldn't download these shipping slips.")),
  });

  function toggle(id: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <s-page heading="Labels" inlineSize="large">
      {selected.size > 0 ? (
        <s-button slot="primary-action" variant="primary" loading={bulk.isPending} onClick={() => bulk.mutate([...selected])}>
          {`Download ${selected.size} shipping ${selected.size === 1 ? "slip" : "slips"}`}
        </s-button>
      ) : null}

      {labels.isError ? (
        <ErrorBanner heading="Couldn't load labels" error={labels.error} onRetry={() => labels.refetch()} />
      ) : null}
      {error ? (
        <s-banner tone="critical" dismissible onDismiss={() => setError(null)}>
          {error}
        </s-banner>
      ) : null}

      <s-section padding="none" accessibilityLabel="Labels">
        <s-table
          paginate={total > 0}
          hasNextPage={page * PAGE_SIZE < total}
          hasPreviousPage={page > 1}
          onNextPage={() => setPage((value) => value + 1)}
          onPreviousPage={() => setPage((value) => Math.max(1, value - 1))}
          loading={labels.isFetching}
        >
          <s-grid slot="filters" gap="small-200" gridTemplateColumns="12rem 1fr" alignItems="end">
            <s-select
              label="Show"
              value={view}
              onChange={(event) => {
                setView(event.currentTarget.value as LabelsView);
                resetView();
              }}
            >
              {VIEWS.map((item) => (
                <s-option key={item.id} value={item.id}>
                  {item.label}
                </s-option>
              ))}
            </s-select>
            <s-search-field
              label="Search"
              placeholder="Search by order number or barcode"
              value={searchInput}
              onInput={(event) => {
                setSearchInput(event.currentTarget.value);
                resetView();
              }}
            />
          </s-grid>

          <s-table-header-row>
            <s-table-header>
              <s-checkbox
                label="Select all ready labels on this page"
                labelAccessibilityVisibility="exclusive"
                checked={allSelected}
                disabled={ready.length === 0}
                onChange={(event) =>
                  setSelected(
                    event.currentTarget.checked ? new Set(ready.map((row) => row.indiaPostLabelId as string)) : new Set()
                  )
                }
              />
            </s-table-header>
            <s-table-header listSlot="primary">Order</s-table-header>
            <s-table-header listSlot="secondary">Barcode</s-table-header>
            <s-table-header>Created</s-table-header>
            <s-table-header listSlot="inline">Status</s-table-header>
            <s-table-header>Download</s-table-header>
          </s-table-header-row>

          <s-table-body>
            {items.map((row) => {
              const state = labelRowState(row);
              const labelId = row.indiaPostLabelId ?? "";
              const busy = (kind: FileKind) =>
                one.isPending && one.variables?.row.shipmentId === row.shipmentId && one.variables.kind === kind;
              return (
                <s-table-row key={row.shipmentId}>
                  <s-table-cell>
                    <s-checkbox
                      label={`Select label for ${row.orderNumber ?? row.barcode ?? "this shipment"}`}
                      labelAccessibilityVisibility="exclusive"
                      checked={selected.has(labelId)}
                      disabled={!state.ready}
                      onChange={(event) => toggle(labelId, event.currentTarget.checked)}
                    />
                  </s-table-cell>
                  <s-table-cell>{row.orderNumber ?? "—"}</s-table-cell>
                  <s-table-cell>{row.barcode ?? "—"}</s-table-cell>
                  <s-table-cell>{row.createdAt ? formatDate(row.createdAt) : "—"}</s-table-cell>
                  <s-table-cell>
                    <StatusBadge label={state.label} tone={state.tone} />
                  </s-table-cell>
                  <s-table-cell>
                    <s-stack direction="inline" gap="small-200">
                      <s-button disabled={!state.ready} loading={busy("label")} onClick={() => one.mutate({ row, kind: "label" })}>
                        India Post label
                      </s-button>
                      <s-button disabled={!state.ready} loading={busy("slip")} onClick={() => one.mutate({ row, kind: "slip" })}>
                        Shipping slip
                      </s-button>
                    </s-stack>
                  </s-table-cell>
                </s-table-row>
              );
            })}
          </s-table-body>
        </s-table>
      </s-section>

      {labels.isSuccess && items.length === 0 ? (
        <EmptyState
          heading={view === "to-print" && !search ? "All labels downloaded" : "No labels found"}
          action={
            view === "to-print" && !search ? (
              <s-button onClick={() => navigate("/shopify/orders")}>Go to orders</s-button>
            ) : undefined
          }
        >
          {view === "to-print" && !search
            ? "Labels appear here once India Post accepts a booking. Book orders to get new labels."
            : "Try another search, or choose a different view under Show."}
        </EmptyState>
      ) : null}
    </s-page>
  );
}
