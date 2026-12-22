"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { printPdfBlob } from "@/lib/print/browser-pdf";
import { beginClientPrint, endClientPrint } from "@/lib/print/client-guard";
import { runPrintShippingSlip } from "@/lib/print/print-shipping-slip";
import { usePrintStation } from "@/lib/hooks/use-print-station";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronsUpDown, ChevronUp, Download, Printer, QrCode, RefreshCw, Search, Tag, Truck, X } from "lucide-react";
import { toast } from "sonner";
import { DataTable, type DataTableColumn } from "@/components/dashboard/data-table";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatusBadge } from "@/components/dashboard/status-badge";
import { LabelCountStrip } from "@/components/labels/label-count-strip";
import { LabelDateFilter, toLabelDateFilterValue } from "@/components/labels/label-date-filter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  committedSearchChanged,
  nextOrdersNumberSort,
  ordersNumberSortState,
  selectionAfterFilterChange,
} from "@/lib/dashboard/orders-list-query";
import {
  labelsApiSearchParams,
  labelsListHref,
  parseLabelsListSearchParams,
  selectedLabelsCaption,
  serializeLabelsListSearchParams,
} from "@/lib/dashboard/labels-list-query";
import { asPaginated } from "@/lib/dashboard/records";
import { DEFAULT_LABEL_TIMEZONE, formatZonedDateTime } from "@/modules/labels/date-range";
import { ApiError, api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { usePlanEntitlements } from "@/lib/hooks/use-plan-entitlements";
import { meCan } from "@/lib/permissions/me";
import { ORDER_SOURCE_LABELS, ORDER_SOURCES } from "@/types/domain";
import { FEATURE } from "@/modules/billing/entitlements";
import {
  defaultLabelTemplatePage,
  templatePageSizeLabel,
  type LabelTemplate,
} from "@/modules/labels/template-schema";
import type { LabelRecord, Paginated } from "@/types/api";

type LabelTableRow = LabelRecord & { rowNumber: number };
type LabelSummary = { total: number; today: number; yesterday: number; timezone: string };

function printLabel(status?: string | null) {
  const value = (status ?? "").toUpperCase();
  if (value === "PRINTED") return { text: "Sent to Windows printer", badge: "PRINTED" };
  if (value === "WAITING") return { text: "Waiting for Print Agent", badge: "WAITING" };
  if (value === "PRINTING") return { text: "Sending to Print Agent", badge: "PRINTING" };
  if (value === "NEEDS_REVIEW") return { text: "Needs verification", badge: "NEEDS_REVIEW" };
  if (value === "FAILED") return { text: "Print failed", badge: "FAILED" };
  return null;
}

function barcodeId(row: LabelRecord) {
  return row.indiaPostLabelId ?? row.india_post_label_id ?? ((row.kind ?? "INDIA_POST") !== "MERCHANT" ? row.id : null);
}

function packingId(row: LabelRecord) {
  return row.packingLabelId ?? row.packing_label_id ?? ((row.kind ?? "") === "MERCHANT" ? row.id : null);
}

function documentsStatus(row: LabelRecord) {
  const barcode = barcodeId(row);
  const packing = packingId(row);
  const barcodeState = String(row.barcodeStatus ?? row.barcode_status ?? (barcode ? row.status : "")).toUpperCase();
  const packingState = String(row.packingStatus ?? row.packing_status ?? (packing ? "READY" : "")).toUpperCase();
  if (barcodeState === "FAILED" || packingState === "FAILED") return "FAILED";
  if (barcode && packing && barcodeState === "READY") return "READY";
  if (barcode && barcodeState === "READY") return "INCOMPLETE";
  return "PROCESSING";
}

async function downloadMergedShippingSlips(ids: string[]) {
  const response = await fetch("/api/v1/labels/bulk-download", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/pdf", "X-Label-Download": "1" },
    body: JSON.stringify({ ids }),
  });
  const { blob, filename } = await readPdfResponse(response, "shipping-slips.pdf");
  await downloadPdfBlob(blob, filename);
}

function shipmentIdOf(row: LabelRecord) {
  return row.shipmentId ?? row.shipment_id ?? null;
}

function rowKey(row: LabelRecord) {
  return barcodeId(row) ?? packingId(row) ?? row.id;
}

function canRetryDocuments(status: string) {
  return status === "INCOMPLETE" || status === "FAILED";
}

type RetryIncompleteBatch = {
  retried: number;
  failed: number;
  skipped: number;
  results: Array<{ message?: string; error?: string }>;
};

function toastRetryBatch(data: RetryIncompleteBatch) {
  if (data.retried && data.failed) {
    toast.success(`${data.retried} labels generated. ${data.failed} failed.`);
    return;
  }
  if (data.failed) {
    toast.error(data.results.find((row) => row.error)?.error || "Could not generate the missing label files.");
    return;
  }
  if (data.retried) {
    toast.success(
      data.retried === 1
        ? data.results.find((row) => row.message)?.message || "Missing label files were generated."
        : `${data.retried} labels generated.`
    );
    return;
  }
  toast.success("Those labels are already complete.");
}

async function readPdfResponse(response: Response, fallbackName: string) {
  if (!response.ok) {
    let message = "Could not load the file.";
    try {
      const payload = (await response.json()) as { message?: string };
      message = payload.message || message;
    } catch {
      message = "Could not load the file.";
    }
    throw new ApiError(message, response.status);
  }
  const blob = await response.blob();
  const type = (response.headers.get("Content-Type") ?? blob.type).toLowerCase();
  if (!type.includes("pdf") && !type.includes("octet-stream")) {
    throw new ApiError("The server did not return a PDF.", response.status);
  }
  const disposition = response.headers.get("Content-Disposition");
  const match = disposition?.match(/filename="?([^"]+)"?/i);
  return {
    blob,
    filename: match?.[1] || fallbackName,
    sourceHeader: response.headers.get("X-Label-Source"),
  };
}

function downloadHeaders(track = false): HeadersInit {
  return track ? { Accept: "application/pdf", "X-Label-Download": "1" } : { Accept: "application/pdf" };
}

async function fetchLabelPdf(id: string, source: "latest" | "shipping-slip", track = false) {
  const response = await fetch(`/api/v1/labels/${id}/${source}`, {
    credentials: "same-origin",
    cache: "no-store",
    headers: downloadHeaders(track),
  });
  return readPdfResponse(response, source === "shipping-slip" ? "shipping-slip.pdf" : "india-post-label.pdf");
}

async function fetchOfficialIndiaPostLabelPdf(
  input: { shipmentId?: string | null; labelId?: string | null },
  track = false
) {
  const shipmentId = input.shipmentId?.trim();
  const labelId = input.labelId?.trim();
  const response = shipmentId
    ? await fetch(`/api/v1/shipments/${shipmentId}/india-post-label`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: downloadHeaders(track),
      })
    : await fetch(`/api/v1/labels/${labelId}/india-post`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: downloadHeaders(track),
      });
  return readPdfResponse(response, "india-post-label.pdf");
}

async function previewPdfBlob(blob: Blob, tab: Window | null) {
  const href = URL.createObjectURL(blob);
  if (tab && !tab.closed) {
    tab.location.replace(href);
  } else {
    window.open(href, "_blank", "noopener,noreferrer");
  }
  window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

async function previewLabelPdf(
  id: string,
  source: "latest" | "shipping-slip",
  tab: Window | null
) {
  try {
    const { blob, sourceHeader } = await fetchLabelPdf(id, source);
    await previewPdfBlob(blob, tab);
    return sourceHeader;
  } catch (error) {
    tab?.close();
    throw error;
  }
}

async function previewOfficialIndiaPostLabel(
  input: { shipmentId?: string | null; labelId?: string | null },
  tab: Window | null
) {
  try {
    const { blob, sourceHeader } = await fetchOfficialIndiaPostLabelPdf(input);
    await previewPdfBlob(blob, tab);
    return sourceHeader;
  } catch (error) {
    tab?.close();
    throw error;
  }
}

function openPreviewTab() {
  return window.open("about:blank", "_blank");
}

async function downloadPdfBlob(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(href);
}

async function downloadLabelPdf(id: string, source: "latest" | "shipping-slip") {
  const { blob, filename, sourceHeader } = await fetchLabelPdf(id, source, true);
  await downloadPdfBlob(blob, filename);
  return sourceHeader;
}

async function downloadOfficialIndiaPostLabel(input: { shipmentId?: string | null; labelId?: string | null }) {
  const { blob, filename, sourceHeader } = await fetchOfficialIndiaPostLabelPdf(input, true);
  await downloadPdfBlob(blob, filename);
  return sourceHeader;
}

function LabelsDashboard() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const listState = useMemo(() => parseLabelsListSearchParams(searchParams), [searchParams]);
  const { kind } = listState;
  const numberSort =
    listState.sort === "order_number" || listState.sort === "-order_number" ? listState.sort : undefined;
  const numberSortState = ordersNumberSortState(listState.sort);
  const [search, setSearch] = useState(listState.q);
  const committedSearchRef = useRef(listState.q);
  const [selected, setSelected] = useState<string[]>([]);
  const queryClient = useQueryClient();
  const entitlements = usePlanEntitlements();
  const printStation = usePrintStation();
  const me = useMe();
  const canWriteLabels = meCan(me.data, "labels.write");
  const canBulk = entitlements.allows(FEATURE.bulk);
  const canOfficialIndiaPostLabel = !entitlements.loading && entitlements.showsOfficialIndiaPostLabel;

  const replaceListState = useCallback(
    (patch: Partial<typeof listState>) => {
      router.replace(labelsListHref(serializeLabelsListSearchParams({ ...listState, ...patch })), { scroll: false });
    },
    [listState, router]
  );

  const toggleOrderNumberSort = useCallback(() => {
    setSelected(selectionAfterFilterChange());
    replaceListState({ page: 1, sort: nextOrdersNumberSort(numberSort) });
  }, [numberSort, replaceListState]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(listState.q), 0);
    return () => window.clearTimeout(timer);
  }, [listState.q]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = search.trim();
      if (committedSearchChanged(committedSearchRef.current, next)) {
        committedSearchRef.current = next;
        setSelected(selectionAfterFilterChange());
        replaceListState({ page: 1, q: next });
        return;
      }
      committedSearchRef.current = next;
    }, 300);
    return () => window.clearTimeout(timer);
  }, [replaceListState, search]);

  const query = useQuery({
    queryKey: ["labels", "list", listState],
    queryFn: () => api<Paginated<LabelRecord>>(`/api/v1/labels?${labelsApiSearchParams(listState).toString()}`),
    placeholderData: keepPreviousData,
    refetchInterval: 5_000,
  });

  const summary = useQuery({
    queryKey: ["labels", "summary"],
    queryFn: () => api<LabelSummary>("/api/v1/labels/summary"),
    refetchInterval: 5_000,
  });
  const timezone = summary.data?.timezone ?? DEFAULT_LABEL_TIMEZONE;

  const templates = useQuery({
    queryKey: ["label-template"],
    queryFn: () => api<{ template: LabelTemplate }>("/api/v1/label-template"),
  });
  const slipSize = templates.data?.template
    ? templatePageSizeLabel(defaultLabelTemplatePage(templates.data.template))
    : null;

  const list = asPaginated<LabelRecord>(query.data, ["labels", "items"]);
  const incompleteIds = list.items
    .filter((row) => documentsStatus(row) === "INCOMPLETE")
    .map(rowKey)
    .filter((id) => (selected.length ? selected.includes(id) : kind === "INCOMPLETE"));

  const bulk = useMutation({
    mutationFn: downloadMergedShippingSlips,
    onSuccess: () => {
      toast.success("Shipping slips downloaded as one PDF.");
      void queryClient.invalidateQueries({ queryKey: ["labels"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const previewLatestLabel = useMutation({
    mutationFn: (input: { shipmentId?: string | null; labelId?: string | null; tab: Window | null }) =>
      previewOfficialIndiaPostLabel({ shipmentId: input.shipmentId, labelId: input.labelId }, input.tab),
    onSuccess: () => {
      toast.success("India Post label generated.");
      void queryClient.invalidateQueries({ queryKey: ["labels"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const previewShippingSlip = useMutation({
    mutationFn: (input: { id: string; tab: Window | null }) =>
      previewLabelPdf(input.id, "shipping-slip", input.tab),
    onSuccess: () => toast.success("Shipping slip opened."),
    onError: (error: Error) => toast.error(error.message),
  });

  const downloadLatestLabel = useMutation({
    mutationFn: (input: { shipmentId?: string | null; labelId?: string | null }) =>
      downloadOfficialIndiaPostLabel(input),
    onSuccess: () => {
      toast.success("India Post label downloaded.");
      void queryClient.invalidateQueries({ queryKey: ["labels"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const downloadShippingSlip = useMutation({
    mutationFn: (id: string) => downloadLabelPdf(id, "shipping-slip"),
    onSuccess: () => {
      toast.success("Shipping slip downloaded.");
      void queryClient.invalidateQueries({ queryKey: ["labels"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const printAllSlips = useMutation({
    mutationFn: async (ids: string[]) => {
      const key = beginClientPrint("bulk-slip-print");
      if (!key) throw new Error("This print is already in progress.");
      try {
        return await api<{
          connected?: boolean;
          downloadPath?: string;
          message?: string;
          slipCount?: number;
          pageCount?: number;
        }>("/api/v1/labels/bulk-print", {
          method: "POST",
          headers: { "Idempotency-Key": key },
          body: JSON.stringify({ ids }),
        });
      } finally {
        endClientPrint("bulk-slip-print");
      }
    },
    onSuccess: (data) => {
      if (!data.connected && data.downloadPath) {
        window.open(data.downloadPath, "_blank", "noopener,noreferrer");
      }
      const count = data.slipCount ?? data.pageCount;
      toast.success(
        count ? `Queued ${count} slips as one PDF` : data.message || "Queued for the Print Agent."
      );
      void queryClient.invalidateQueries({ queryKey: ["labels"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const printShippingSlip = useMutation({
    mutationFn: async (input: { shipmentId: string; labelId: string }) => {
      const connected = Boolean(printStation.data?.connected);
      return runPrintShippingSlip({
        connected,
        shipmentId: input.shipmentId,
        labelId: input.labelId,
        queueName: printStation.data?.selectedPrinterName ?? printStation.data?.selected_printer_name,
        fetchSlipPdf: async (labelId) => {
          const { blob } = await fetchLabelPdf(labelId, "shipping-slip");
          return blob;
        },
        printPdf: async (blob) => {
          await printPdfBlob(blob);
        },
        queueAgentPrint: async (shipmentId) => {
          const key = beginClientPrint(`custom-print:${shipmentId}`);
          if (!key) throw new Error("This print is already in progress.");
          try {
            return await api<{
              message?: string;
              connected?: boolean;
              downloadPath?: string;
              job?: { printerName?: string | null; printer_name?: string | null };
            }>("/api/v1/label-template/custom-print", {
              method: "POST",
              headers: { "Idempotency-Key": key },
              body: JSON.stringify({ shipmentId }),
            });
          } finally {
            endClientPrint(`custom-print:${shipmentId}`);
          }
        },
      });
    },
    onSuccess: (data) => {
      toast.success(data.message);
      void queryClient.invalidateQueries({ queryKey: ["labels"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const reprint = useMutation({
    mutationFn: async (jobId: string) => {
      const key = beginClientPrint(`reprint:${jobId}`);
      if (!key) throw new Error("This reprint is already in progress.");
      try {
        return await api<{ message?: string }>(`/api/v1/print-jobs/${jobId}/reprint`, {
          method: "POST",
          headers: { "Idempotency-Key": key },
          body: JSON.stringify({}),
        });
      } finally {
        endClientPrint(`reprint:${jobId}`);
      }
    },
    onSuccess: (data) => {
      toast.success(data.message || "Reprint queued for the Print Agent.");
      void queryClient.invalidateQueries({ queryKey: ["labels"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const retryOne = useMutation({
    mutationFn: (id: string) =>
      api<{ message?: string }>(`/api/v1/labels/${id}/retry`, { method: "POST" }),
    onSuccess: (data) => {
      toast.success(data.message || "Missing label files were generated.");
      void queryClient.invalidateQueries({ queryKey: ["labels"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const retryIncomplete = useMutation({
    mutationFn: (ids: string[]) =>
      api<RetryIncompleteBatch>("/api/v1/labels/retry-incomplete", {
        method: "POST",
        body: JSON.stringify({ ids }),
      }),
    onSuccess: (data) => {
      toastRetryBatch(data);
      void queryClient.invalidateQueries({ queryKey: ["labels"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const filtersActive =
    listState.date !== "all" ||
    Boolean(listState.q) ||
    listState.kind !== "ALL" ||
    listState.source !== "all" ||
    listState.downloaded !== "all";

  const rows: LabelTableRow[] = list.items.map((row, index) => ({
    ...row,
    rowNumber: (list.page - 1) * list.pageSize + index + 1,
  }));

  const columns: DataTableColumn<LabelTableRow>[] = [
    {
      id: "rowNumber",
      header: "#",
      hug: true,
      width: 56,
      cell: (row) => <span className="tabular-nums text-sm text-muted">{row.rowNumber}</span>,
    },
    {
      id: "label",
      header: "Order",
      sort: {
        state: numberSortState,
        onToggle: toggleOrderNumberSort,
        title: "Sort by order number",
      },
      cell: (row) => {
        const source = row.orderSource ?? row.order_source;
        return (
          <div className="flex min-w-[7rem] flex-wrap items-center gap-2">
            <p className="font-semibold text-foreground">{row.orderNumber ?? row.order_number ?? row.id.slice(0, 8)}</p>
            {source ? <StatusBadge value={source} /> : null}
          </div>
        );
      },
    },
    {
      id: "generated",
      header: "Generated Date",
      cell: (row) => (
        <p className="whitespace-nowrap text-sm text-muted">
          {formatZonedDateTime(row.createdAt ?? row.created_at, timezone, true)}
        </p>
      ),
    },
    {
      id: "downloaded",
      header: "Downloaded",
      cell: (row) => (
        <p className="whitespace-nowrap text-sm text-muted">
          {formatZonedDateTime(row.downloadedAt ?? row.downloaded_at, timezone, true)}
        </p>
      ),
    },
    {
      id: "tracking",
      header: "Tracking",
      cell: (row) => (
        <span className="font-mono text-sm">{row.trackingNumber ?? row.tracking_number ?? row.barcode ?? "—"}</span>
      ),
    },
    {
      id: "documents",
      header: "Documents",
      cell: (row) => {
        const indiaId = barcodeId(row);
        const packId = packingId(row);
        const labelId = indiaId ?? packId;
        const shipmentId = shipmentIdOf(row);
        const canGenerateOfficial = Boolean(shipmentId || labelId);
        const labelPreviewBusy =
          previewLatestLabel.isPending &&
          (previewLatestLabel.variables?.shipmentId ?? previewLatestLabel.variables?.labelId) ===
            (shipmentId || labelId);
        const slipPreviewBusy = previewShippingSlip.isPending && previewShippingSlip.variables?.id === labelId;
        const labelDownloadBusy =
          downloadLatestLabel.isPending &&
          (downloadLatestLabel.variables?.shipmentId ?? downloadLatestLabel.variables?.labelId) ===
            (shipmentId || labelId);
        const slipDownloadBusy = downloadShippingSlip.isPending && downloadShippingSlip.variables === labelId;
        const slipPrintBusy =
          printShippingSlip.isPending &&
          printShippingSlip.variables?.labelId === labelId &&
          printShippingSlip.variables?.shipmentId === shipmentId;
        const labelBusy = labelPreviewBusy || labelDownloadBusy;
        const slipBusy = slipPreviewBusy || slipDownloadBusy || slipPrintBusy;
        const indiaReady =
          Boolean(indiaId) &&
          String(row.barcodeStatus ?? row.barcode_status ?? (indiaId ? row.status : "")).toUpperCase() === "READY";
        return (
          <div className="flex flex-wrap gap-2" onClick={(event) => event.stopPropagation()}>
            {canOfficialIndiaPostLabel ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!canGenerateOfficial || labelBusy}
                  onClick={() =>
                    canGenerateOfficial &&
                    previewLatestLabel.mutate({ shipmentId, labelId, tab: openPreviewTab() })
                  }
                >
                  {indiaId ? <Check className="size-4 text-emerald-600" /> : <QrCode className="size-4" />}
                  {labelPreviewBusy ? "Generating…" : "India Post Label"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!canGenerateOfficial || labelBusy}
                  onClick={() => canGenerateOfficial && downloadLatestLabel.mutate({ shipmentId, labelId })}
                >
                  <Download className="size-4" />
                  {labelDownloadBusy ? "Generating…" : "Download Label PDF"}
                </Button>
              </>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!indiaReady || slipBusy}
              onClick={() => labelId && previewShippingSlip.mutate({ id: labelId, tab: openPreviewTab() })}
            >
              <Truck className="size-4" />
              {slipPreviewBusy ? "Opening…" : "Shipping Slip"}
              {slipSize ? (
                <span className="rounded bg-brand px-1 py-px text-[9px] font-bold leading-none text-white">
                  {slipSize}
                </span>
              ) : null}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!indiaReady || slipBusy}
              onClick={() => labelId && downloadShippingSlip.mutate(labelId)}
            >
              <Download className="size-4" />
              {slipDownloadBusy ? "Downloading…" : "Download Slip PDF"}
            </Button>
            {canWriteLabels ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={!indiaReady || !shipmentId || !labelId || slipBusy || printStation.isLoading}
                onClick={() =>
                  shipmentId && labelId && printShippingSlip.mutate({ shipmentId, labelId })
                }
              >
                <Printer className="size-4" />
                {slipPrintBusy ? "Sending…" : "Print Shipping Slip"}
              </Button>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "status",
      header: "Status",
      cell: (row) => {
        const status = documentsStatus(row);
        const info = printLabel(row.printStatus ?? row.print_status);
        const retryId = rowKey(row);
        const retryBusy = retryOne.isPending && retryOne.variables === retryId;
        return (
          <div className="space-y-1">
            <StatusBadge value={status} />
            {canRetryDocuments(status) ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={retryBusy || retryIncomplete.isPending}
                onClick={(event) => {
                  event.stopPropagation();
                  retryOne.mutate(retryId);
                }}
              >
                <RefreshCw className="size-4" />
                {retryBusy ? "Retrying…" : "Retry"}
              </Button>
            ) : null}
            {info ? <StatusBadge value={info.badge} /> : null}
            {info ? <p className="text-xs text-muted">{info.text}</p> : null}
            {canWriteLabels && (info?.badge === "NEEDS_REVIEW" || info?.badge === "FAILED") && (row.printJob?.id || row.print_job?.id) ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={reprint.isPending}
                onClick={(event) => {
                  event.stopPropagation();
                  reprint.mutate(String(row.printJob?.id || row.print_job?.id));
                }}
              >
                Reprint
              </Button>
            ) : null}
            {row.printError || row.print_error ? (
              <p className="max-w-[16rem] text-xs text-muted">{row.printError ?? row.print_error}</p>
            ) : null}
          </div>
        );
      },
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Labels"
        description="One row per shipment. Preview the India Post barcode and packing slip from the same row."
        actions={
          <>
            <Link href="/dashboard/labels/templates">
              <Button type="button" variant="secondary">
                Shipping templates
              </Button>
            </Link>
            <Button
              type="button"
              variant="secondary"
              disabled={incompleteIds.length === 0 || retryIncomplete.isPending || retryOne.isPending}
              onClick={() => retryIncomplete.mutate(incompleteIds)}
            >
              <RefreshCw className="size-4" />
              {retryIncomplete.isPending ? "Retrying…" : "Retry incomplete"}
            </Button>
            {canBulk ? null : (
              <Button type="button" variant="secondary" onClick={() => router.push("/dashboard/billing")}>
                Upgrade plan
              </Button>
            )}
          </>
        }
      />
      <LabelCountStrip
        loading={summary.isLoading}
        filteredLoading={query.isLoading}
        total={summary.data?.total}
        today={summary.data?.today}
        yesterday={summary.data?.yesterday}
        filtered={list.total}
      />
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <LabelDateFilter
          value={toLabelDateFilterValue(listState)}
          onChange={(next) => {
            setSelected(selectionAfterFilterChange());
            replaceListState({
              page: 1,
              date: next.kind,
              on: next.kind === "custom" ? next.on : null,
              from: next.kind === "range" ? next.from : null,
              to: next.kind === "range" ? next.to : null,
            });
          }}
        />
        <Select
          value={listState.source}
          onValueChange={(value) => {
            setSelected(selectionAfterFilterChange());
            replaceListState({ page: 1, source: value as typeof listState.source });
          }}
        >
          <SelectTrigger className="h-9 w-full shadow-none sm:w-44" aria-label="Order source">
            <SelectValue placeholder="Source" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All sources</SelectItem>
            {ORDER_SOURCES.map((item) => (
              <SelectItem key={item} value={item}>
                {ORDER_SOURCE_LABELS[item]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        </div>
        <div className="flex w-full max-w-sm items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-9 shrink-0 lg:hidden"
            title="Sort by order number"
            onClick={toggleOrderNumberSort}
          >
            Order
            {numberSortState === "asc" ? (
              <ChevronUp className="size-3.5" aria-hidden />
            ) : numberSortState === "desc" ? (
              <ChevronDown className="size-3.5" aria-hidden />
            ) : (
              <ChevronsUpDown className="size-3.5 opacity-50" aria-hidden />
            )}
          </Button>
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search order, tracking, or barcode"
            aria-label="Search labels"
            className="h-9 pl-9"
          />
        </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {(
          [
            ["ALL", "All shipments"],
            ["COMPLETE", "Both ready"],
            ["INCOMPLETE", "Incomplete"],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            type="button"
            size="sm"
            variant={kind === value ? "primary" : "secondary"}
            onClick={() => {
              setSelected(selectionAfterFilterChange());
              replaceListState({ kind: value, page: 1 });
            }}
          >
            {label}
          </Button>
        ))}
        <span className="mx-1 hidden h-8 w-px self-center bg-border sm:block" aria-hidden />
        {(
          [
            ["all", "All downloads"],
            ["yes", "Downloaded"],
            ["no", "Not downloaded"],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            type="button"
            size="sm"
            variant={listState.downloaded === value ? "primary" : "secondary"}
            onClick={() => {
              setSelected(selectionAfterFilterChange());
              replaceListState({ downloaded: value, page: 1 });
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      {selected.length > 0 ? (
        <div
          className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
          role="status"
          aria-live="polite"
        >
          <p className="text-sm font-semibold text-ink">{selectedLabelsCaption(selected.length)}</p>
          <div className="flex flex-wrap gap-2">
            {canWriteLabels ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                title={canBulk ? "Queue selected slips as one PDF" : "Bulk printing is on Pro"}
                disabled={canBulk ? printAllSlips.isPending : false}
                onClick={() => {
                  if (!canBulk) {
                    router.push("/dashboard/billing");
                    return;
                  }
                  printAllSlips.mutate(selected);
                }}
              >
                <Printer className="size-4" />
                {printAllSlips.isPending ? "Sending…" : "Print Selected"}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={canBulk ? bulk.isPending : false}
              onClick={() => {
                if (!canBulk) {
                  router.push("/dashboard/billing");
                  return;
                }
                bulk.mutate(selected);
              }}
            >
              <Download className="size-4" />
              {canBulk ? (bulk.isPending ? "Downloading…" : "Download Selected") : "Upgrade plan"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setSelected([])}>
              <X className="size-4" />
              Clear Selection
            </Button>
          </div>
        </div>
      ) : null}
      <div data-tour="labels-table">
        <DataTable
          columns={columns}
          data={rows}
          loading={query.isLoading}
          fetching={query.isFetching}
          error={query.error instanceof Error ? query.error : null}
          emptyTitle={filtersActive ? "No labels match these filters" : "No labels yet"}
          emptyDescription={
            filtersActive
              ? "Try a different date, source, download status, search, or document status."
              : "When a shipment is booked, the India Post barcode and packing slip appear on one row."
          }
          emptyAction={
            filtersActive ? null : (
              <div className="flex items-center gap-2 text-muted">
                <Tag className="size-4" />
                Connect India Post to generate labels.
              </div>
            )
          }
          page={list.page}
          pageSize={list.pageSize}
          total={list.total}
          onPageChange={(nextPage) => replaceListState({ page: nextPage })}
          selectable
          selectedIds={selected}
          onSelectionChange={setSelected}
          getRowId={rowKey}
        />
      </div>
    </div>
  );
}

export default function LabelsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <Skeleton className="h-16 w-full" />
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <LabelsDashboard />
    </Suspense>
  );
}
