"use client";

import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "@/lib/hooks/use-api";
import { useMe } from "@/lib/hooks/use-me";
import { hasPermission } from "@/lib/permissions/rbac";
import type { StorefrontPreviewSettings } from "@/modules/storefront/preview";
import type { FeaturedProductSummary } from "@/modules/storefront/service";
import type { StoreBuilderState, StoreDraft, StoreLayoutVersion } from "@/modules/storefront/builder";
import type { StoreLayout } from "@/modules/storefront/layout/schema";
import type { StorePayload } from "@/components/storefront/store-types";

/** GET /api/v1/inventory/storefront — the live (immediate) store settings. */
export type Storefront = StorefrontPreviewSettings & {
  published: boolean;
  storeUrl: string;
  storeSubdomainUrl?: string;
  storeHostSuffix?: string;
  subdomainsEnabled?: boolean;
  footerPreview: StorePayload["footer"];
  featuredProducts?: FeaturedProductSummary[];
  logoPath?: string | null;
  upiId?: string | null;
  gpayNumber?: string | null;
  qrImageUrl?: string | null;
  qrImagePath?: string | null;
  publishedLayout?: StoreLayout | null;
  businessCategory?: string | null;
  whatsappPhone?: string | null;
};

/** How long the editors wait after the last edit before saving the draft. */
export const AUTOSAVE_MS = 1200;
export const STOREFRONT_KEY = ["inventory-storefront"] as const;
export const BUILDER_KEY = ["store-builder"] as const;
export const VERSIONS_KEY = ["store-builder", "versions"] as const;

export function useCanEditStore() {
  const me = useMe();
  const role = me.data?.role ?? "VIEWER";
  return {
    canWrite: hasPermission(role, "products.write"),
    isAdmin: role === "OWNER" || role === "ADMIN",
    loading: me.isPending,
    /** The role is not known, so nothing can be said about rights. */
    failed: me.isError && !me.data,
    retry: () => me.refetch(),
  };
}

export function useStorefront() {
  return useQuery({ queryKey: STOREFRONT_KEY, queryFn: () => api<Storefront>("/api/v1/inventory/storefront") });
}

/** Saves operational settings that apply immediately (visibility, name, SEO, payments, tracking). */
export function useStorefrontSave() {
  const queryClient = useQueryClient();
  return useMutation({
    scope: { id: "storefront-settings" },
    mutationFn: (patch: Record<string, unknown>) =>
      api<Storefront>("/api/v1/inventory/storefront", { method: "PATCH", body: JSON.stringify(patch) }),
    onSuccess: (data) => queryClient.setQueryData(STOREFRONT_KEY, data),
    onError: (error: Error) => toast.error(error.message),
  });
}

/** Saves a photo for a section and returns its web address. */
export async function uploadSectionImage(file: File): Promise<string> {
  const body = new FormData();
  body.append("image", file);
  return (await api<{ url: string }>("/api/v1/inventory/storefront/pages/image", { method: "POST", body })).url;
}

export function useStoreBuilder() {
  return useQuery({ queryKey: BUILDER_KEY, queryFn: () => api<StoreBuilderState>("/api/v1/inventory/storefront/builder") });
}

const DRAFT_SCOPE = "store-builder-draft";

/** Something that changes the draft is on its way, for example the last save of an editor that was just closed. */
export function useIsDraftChanging() {
  return useIsMutating({ predicate: ({ options }) => options.scope?.id === DRAFT_SCOPE }) > 0;
}

export function useBuilderMutations() {
  const queryClient = useQueryClient();
  /** Stops a read that started before the change, so it can't put the old copy back. */
  const setState = async (state: StoreBuilderState) => {
    await queryClient.cancelQueries({ queryKey: BUILDER_KEY, exact: true });
    queryClient.setQueryData(BUILDER_KEY, state);
  };
  const onState = async (state: StoreBuilderState) => {
    await setState(state);
    void queryClient.invalidateQueries({ queryKey: STOREFRONT_KEY });
  };
  const saveDraft = useMutation({
    scope: { id: DRAFT_SCOPE },
    mutationFn: (input: StoreDraft & { expectedDraftUpdatedAt?: string | null }) =>
      api<StoreBuilderState>("/api/v1/inventory/storefront/builder/draft", { method: "PUT", body: JSON.stringify(input) }),
    onSuccess: setState,
  });
  /** Reads the draft again after an answer got lost. Until then nobody knows what the server holds, so it counts as a change. */
  const readAgain = useMutation({ scope: { id: DRAFT_SCOPE }, mutationFn: (read: () => Promise<unknown>) => read() });
  const publish = useMutation({
    scope: { id: DRAFT_SCOPE },
    mutationFn: (expectedDraftUpdatedAt: string | null) =>
      api<StoreBuilderState>("/api/v1/inventory/storefront/builder/publish", { method: "POST", body: JSON.stringify({ expectedDraftUpdatedAt }) }),
    onSuccess: async (state) => {
      await onState(state);
      void queryClient.invalidateQueries({ queryKey: VERSIONS_KEY });
    },
  });
  const discard = useMutation({
    scope: { id: DRAFT_SCOPE },
    mutationFn: () => api<StoreBuilderState>("/api/v1/inventory/storefront/builder/draft", { method: "DELETE" }),
    onSuccess: onState,
  });
  const restore = useMutation({
    scope: { id: DRAFT_SCOPE },
    mutationFn: (versionId: string) => api<StoreBuilderState>(`/api/v1/inventory/storefront/versions/${versionId}/restore`, { method: "POST" }),
    onSuccess: onState,
  });
  const revertClassic = useMutation({
    mutationFn: () => api<StoreBuilderState>("/api/v1/inventory/storefront/builder/revert-classic", { method: "POST" }),
    onSuccess: async (state) => {
      await onState(state);
      void queryClient.invalidateQueries({ queryKey: VERSIONS_KEY });
    },
  });
  const setCategory = useMutation({
    mutationFn: (businessCategory: string | null) =>
      api<StoreBuilderState>("/api/v1/inventory/storefront/builder/category", { method: "PATCH", body: JSON.stringify({ businessCategory }) }),
    onSuccess: onState,
    onError: (error: Error) => toast.error(error.message),
  });
  return { saveDraft, readAgain, publish, discard, restore, revertClassic, setCategory };
}

export function useLayoutVersions(enabled = true) {
  return useQuery({ queryKey: VERSIONS_KEY, enabled, queryFn: () => api<StoreLayoutVersion[]>("/api/v1/inventory/storefront/versions") });
}
