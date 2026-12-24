"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { api } from "@/lib/hooks/use-api";
import type { PageContent } from "@/modules/storefront/pages/content";
import type { StoreFacts } from "@/modules/storefront/pages/facts";
import type { createStorePageSchema, listStorePages, StorePageState, StorePageSummary } from "@/modules/storefront/pages/service";
import { STOREFRONT_KEY } from "./use-store-builder";

const PAGES_URL = "/api/v1/inventory/storefront/pages";

export type StorePageList = Awaited<ReturnType<typeof listStorePages>>;
export type NewStorePage = z.input<typeof createStorePageSchema>;
/** `expectedDraftUpdatedAt` is the `draftUpdatedAt` of the last server response. */
type Versioned = { id: string; expectedDraftUpdatedAt: string | null };

export const STORE_PAGES_KEY = ["store-pages"] as const;
export const storePageKey = (id: string) => ["store-pages", "page", id] as const;

/** Someone else changed the page. An address that is taken has the same error code, so the message decides. */
export function isStalePageError(error: unknown) {
  return error instanceof Error && /changed this page/i.test(error.message);
}

export function useStorePages() {
  return useQuery({ queryKey: STORE_PAGES_KEY, queryFn: () => api<StorePageList>(PAGES_URL) });
}

export function useStorePage(id: string) {
  return useQuery({ queryKey: storePageKey(id), queryFn: () => api<StorePageState>(`${PAGES_URL}/${id}`) });
}

export function useStoreFacts() {
  return useQuery({ queryKey: ["store-page-facts"], queryFn: () => api<StoreFacts>(`${PAGES_URL}/facts`) });
}

function toSummary({ id, kind, slug, title, status, hasUnpublishedChanges, publishedAt }: StorePageState): StorePageSummary {
  return { id, kind, slug, title, status, hasUnpublishedChanges, publishedAt };
}

/** Every mutation rejects with the server's message; callers show it. */
export function useStorePageMutations() {
  const queryClient = useQueryClient();

  /** Stops reads that started before the change, so they can't put the old copy back. */
  const stopReads = (id: string) =>
    Promise.all([
      queryClient.cancelQueries({ queryKey: STORE_PAGES_KEY, exact: true }),
      queryClient.cancelQueries({ queryKey: storePageKey(id), exact: true }),
    ]);
  const refreshList = (change: (list: StorePageList) => StorePageList) => {
    queryClient.setQueryData<StorePageList>(STORE_PAGES_KEY, (list) => list && change(list));
    void queryClient.invalidateQueries({ queryKey: STORE_PAGES_KEY, exact: true });
  };
  const refreshStore = () => void queryClient.invalidateQueries({ queryKey: STOREFRONT_KEY });

  const onAdded = async (page: StorePageState) => {
    await stopReads(page.id);
    queryClient.setQueryData(storePageKey(page.id), page);
    refreshList((list) => ({
      pages: [...list.pages.filter((item) => item.id !== page.id), toSummary(page)],
      readyMade: list.readyMade.filter((item) => item.kind !== page.kind),
    }));
  };
  const onChanged = async (page: StorePageState) => {
    await stopReads(page.id);
    // Without an entry the page isn't open or was deleted meanwhile, and must not come back.
    if (queryClient.getQueryState(storePageKey(page.id))) queryClient.setQueryData(storePageKey(page.id), page);
    refreshList((list) => ({ ...list, pages: list.pages.map((item) => (item.id === page.id ? toSummary(page) : item)) }));
  };
  const onLiveChanged = async (page: StorePageState) => {
    await onChanged(page);
    refreshStore();
  };

  const create = useMutation({
    mutationFn: (input: NewStorePage) => api<StorePageState>(PAGES_URL, { method: "POST", body: JSON.stringify(input) }),
    onSuccess: onAdded,
  });
  const saveDraft = useMutation({
    scope: { id: "store-page-draft" },
    mutationFn: ({ id, ...input }: Versioned & { content: PageContent; slug: string }) =>
      api<StorePageState>(`${PAGES_URL}/${id}/draft`, { method: "PUT", body: JSON.stringify(input) }),
    onSuccess: onChanged,
  });
  const discard = useMutation({
    mutationFn: ({ id, expectedDraftUpdatedAt }: Versioned) =>
      api<StorePageState>(`${PAGES_URL}/${id}/draft?${new URLSearchParams({ expectedDraftUpdatedAt: expectedDraftUpdatedAt ?? "" })}`, { method: "DELETE" }),
    onSuccess: onChanged,
  });
  const publish = useMutation({
    mutationFn: ({ id, expectedDraftUpdatedAt }: Versioned) =>
      api<StorePageState>(`${PAGES_URL}/${id}/publish`, { method: "POST", body: JSON.stringify({ expectedDraftUpdatedAt }) }),
    onSuccess: onLiveChanged,
  });
  const hide = useMutation({
    mutationFn: (id: string) => api<StorePageState>(`${PAGES_URL}/${id}/hide`, { method: "POST" }),
    onSuccess: onLiveChanged,
  });
  const duplicate = useMutation({
    mutationFn: (id: string) => api<StorePageState>(`${PAGES_URL}/${id}/duplicate`, { method: "POST" }),
    onSuccess: onAdded,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<{ deleted: true }>(`${PAGES_URL}/${id}`, { method: "DELETE" }),
    onSuccess: async (_, id) => {
      await stopReads(id);
      queryClient.removeQueries({ queryKey: storePageKey(id), exact: true });
      refreshList((list) => ({ ...list, pages: list.pages.filter((item) => item.id !== id) }));
      refreshStore();
    },
  });
  return { create, saveDraft, discard, publish, hide, duplicate, remove };
}
