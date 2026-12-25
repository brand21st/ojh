"use client";

import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { errorMessage, useShopifyApi, useShopifyDownload } from "@/components/shopify-app/api";
import { showToast } from "@/components/shopify-app/app-bridge";
import { formatDate, manifestStatusBadge } from "@/components/shopify-app/format";
import type { ManifestList, ManifestSummary } from "@/components/shopify-app/types";
import { EmptyState, ErrorBanner, StatusBadge } from "@/components/shopify-app/ui";

const PAGE_SIZE = 20;

type DownloadKind = "pdf" | "excel";

const DOWNLOADS: Record<DownloadKind, { path: (id: string) => string; extension: string; label: string }> = {
  pdf: { path: (id) => `manifests/${id}/export?format=pdf`, extension: "pdf", label: "PDF" },
  excel: { path: (id) => `manifests/${id}/india-post-excel`, extension: "xlsx", label: "India Post Excel" },
};

type ModalElement = HTMLElementTagNameMap["s-modal"];

/** Only a draft with parcels on it can be closed; an empty draft has nothing to hand over. */
export function canCloseManifest(manifest: Pick<ManifestSummary, "status" | "shipmentCount">) {
  return String(manifest.status).toUpperCase() === "DRAFT" && manifest.shipmentCount > 0;
}

function manifestTitle(manifest: ManifestSummary) {
  return manifest.number || manifest.name || "Draft manifest";
}

export function ShopifyManifestsPage() {
  const api = useShopifyApi();
  const download = useShopifyDownload();
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState<ManifestSummary | null>(null);

  const manifests = useQuery({
    queryKey: ["manifests", page],
    queryFn: () => api<ManifestList>(`manifests?page=${page}&pageSize=${PAGE_SIZE}`),
    placeholderData: keepPreviousData,
  });

  // Adds every booked parcel that isn't on a manifest yet to today's draft for its post office.
  const create = useMutation({
    mutationFn: () => api<{ added: number; manifestIds: string[] }>("manifests", { method: "POST", body: {} }),
    onSuccess: (result) => {
      setError(null);
      showToast(
        result.added > 0
          ? `Added ${result.added} ${result.added === 1 ? "parcel" : "parcels"} to a manifest`
          : "Every booked parcel is already on a manifest"
      );
      setPage(1);
      void manifests.refetch();
    },
    onError: (caught) => setError(errorMessage(caught)),
  });

  const save = useMutation({
    mutationFn: ({ manifest, kind }: { manifest: ManifestSummary; kind: DownloadKind }) => {
      const file = DOWNLOADS[kind];
      const base = manifestTitle(manifest).replace(/[^A-Za-z0-9._-]/g, "_");
      return download(file.path(manifest.id), `manifest_${base}.${file.extension}`);
    },
    onSuccess: (name) => {
      setError(null);
      showToast(`Downloaded ${name}`);
    },
    onError: (caught) => setError(errorMessage(caught, "Couldn't download this manifest.")),
  });

  const close = useMutation({
    mutationFn: (manifest: ManifestSummary) =>
      api<ManifestSummary>(`manifests/${manifest.id}/close`, { method: "POST", body: {} }),
    onSuccess: (closed) => {
      setError(null);
      setClosing(null);
      showToast(`${closed.number ? `Manifest ${closed.number}` : "Manifest"} closed. Download it for the post office counter.`);
      void manifests.refetch();
    },
    onError: (caught) => {
      setClosing(null);
      setError(errorMessage(caught, "Couldn't close this manifest."));
    },
  });

  const items = manifests.data?.items ?? [];
  const total = manifests.data?.total ?? 0;
  const waiting = manifests.data?.summary.awaitingManifest ?? 0;

  return (
    <s-page heading="Manifests" inlineSize="large">
      <s-button slot="primary-action" variant="primary" loading={create.isPending} onClick={() => create.mutate()}>
        Create manifest
      </s-button>

      {manifests.isError ? (
        <ErrorBanner heading="Couldn't load manifests" error={manifests.error} onRetry={() => manifests.refetch()} />
      ) : null}
      {error ? (
        <s-banner tone="critical" dismissible onDismiss={() => setError(null)}>
          {error}
        </s-banner>
      ) : null}
      {waiting > 0 ? (
        <s-banner tone="info" heading={`${waiting} booked ${waiting === 1 ? "parcel isn't" : "parcels aren't"} on a manifest yet`}>
          Choose Create manifest to add them, then download the manifest for your post office counter.
        </s-banner>
      ) : null}

      {items.length > 0 || !manifests.isSuccess ? (
        <s-section padding="none" accessibilityLabel="Manifests">
          <s-table
            paginate={total > PAGE_SIZE}
            hasNextPage={page * PAGE_SIZE < total}
            hasPreviousPage={page > 1}
            onNextPage={() => setPage((value) => value + 1)}
            onPreviousPage={() => setPage((value) => Math.max(1, value - 1))}
            loading={manifests.isFetching}
          >
            <s-table-header-row>
              <s-table-header listSlot="primary">Manifest</s-table-header>
              <s-table-header>Date</s-table-header>
              <s-table-header listSlot="secondary">Post office</s-table-header>
              <s-table-header format="numeric">Parcels</s-table-header>
              <s-table-header listSlot="inline">Status</s-table-header>
              <s-table-header>Actions</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {items.map((manifest) => (
                <s-table-row key={manifest.id}>
                  <s-table-cell>{manifestTitle(manifest)}</s-table-cell>
                  <s-table-cell>{manifest.date ? formatDate(manifest.date) : "—"}</s-table-cell>
                  <s-table-cell>{manifest.officeName ?? "—"}</s-table-cell>
                  <s-table-cell>{String(manifest.shipmentCount)}</s-table-cell>
                  <s-table-cell>
                    <StatusBadge {...manifestStatusBadge(manifest.status)} />
                  </s-table-cell>
                  <s-table-cell>
                    <s-stack direction="inline" gap="small-200">
                      {canCloseManifest(manifest) ? (
                        <s-button variant="primary" onClick={() => setClosing(manifest)}>
                          Close
                        </s-button>
                      ) : null}
                      {(Object.keys(DOWNLOADS) as DownloadKind[]).map((kind) => (
                        <s-button
                          key={kind}
                          disabled={manifest.shipmentCount === 0}
                          loading={save.isPending && save.variables?.manifest.id === manifest.id && save.variables.kind === kind}
                          onClick={() => save.mutate({ manifest, kind })}
                        >
                          {DOWNLOADS[kind].label}
                        </s-button>
                      ))}
                    </s-stack>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      ) : (
        <EmptyState heading="No manifests yet">
          After you book orders, choose Create manifest to list them for India Post pickup, then download the PDF or
          India Post Excel.
        </EmptyState>
      )}

      <CloseManifestModal
        manifest={closing}
        closing={close.isPending}
        onConfirm={(manifest) => close.mutate(manifest)}
        onCancel={() => setClosing(null)}
      />
    </s-page>
  );
}

function CloseManifestModal({
  manifest,
  closing,
  onConfirm,
  onCancel,
}: {
  manifest: ManifestSummary | null;
  closing: boolean;
  onConfirm: (manifest: ManifestSummary) => void;
  onCancel: () => void;
}) {
  const modal = useRef<ModalElement>(null);

  // Sync the web component's overlay with the selected manifest (DOM side effect only).
  useEffect(() => {
    if (manifest) modal.current?.showOverlay();
    else modal.current?.hideOverlay();
  }, [manifest]);

  const parcels = manifest?.shipmentCount ?? 0;

  return (
    <s-modal ref={modal} heading="Close this manifest?" size="base" onHide={() => !closing && onCancel()}>
      <s-stack gap="base">
        <s-paragraph>
          {`${parcels} ${parcels === 1 ? "parcel" : "parcels"} at ${manifest?.officeName ?? "your post office"} will be locked on this manifest and it gets its final manifest number. New bookings go on a new manifest.`}
        </s-paragraph>
        <s-paragraph color="subdued">
          If you turned on manifest email or WhatsApp in PostBus, it is sent when you close. To reopen a closed manifest, use
          Manifests in the PostBus dashboard.
        </s-paragraph>
      </s-stack>
      <s-button
        slot="primary-action"
        variant="primary"
        loading={closing}
        onClick={() => manifest && onConfirm(manifest)}
      >
        Close manifest
      </s-button>
      <s-button slot="secondary-actions" disabled={closing} onClick={onCancel}>
        Cancel
      </s-button>
    </s-modal>
  );
}
