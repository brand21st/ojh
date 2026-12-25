"use client";

import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { api, ApiError } from "@/lib/hooks/use-api";
import { STALE_PAGE_MESSAGE, type PageContent } from "@/modules/storefront/pages/content";
import type { StoreFacts } from "@/modules/storefront/pages/facts";
import { READY_MADE_TITLES } from "@/modules/storefront/pages/ready-made";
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
  return error instanceof Error && error.message === STALE_PAGE_MESSAGE;
}

/** Any other 404 comes from something in between, like a proxy during a deploy, and says nothing about the page. */
export const isMissingPageError = (error: unknown) => error instanceof ApiError && error.status === 404 && error.code === "RESOURCE_NOT_FOUND";

export function useStorePages() {
  return useQuery({ queryKey: STORE_PAGES_KEY, queryFn: () => api<StorePageList>(PAGES_URL) });
}

/** Always reads the page again when it opens. Until `isFresh`, `data` can be an old copy: don't edit or save from it. */
export function useStorePage(id: string) {
  const query = useQuery({ queryKey: storePageKey(id), staleTime: 0, queryFn: () => api<StorePageState>(`${PAGES_URL}/${id}`) });
  return { ...query, isFresh: query.isSuccess && query.isFetchedAfterMount };
}

const SAVE_SCOPE = "store-page-draft";

/** A save of this page is on its way, for example the last one of an editor that was just closed. */
export function useIsSavingPage(id: string) {
  return useIsMutating({ predicate: ({ options, state }) => options.scope?.id === SAVE_SCOPE && (state.variables as Versioned | undefined)?.id === id }) > 0;
}

export function useStoreFacts() {
  return useQuery({ queryKey: ["store-page-facts"], queryFn: () => api<StoreFacts>(`${PAGES_URL}/facts`) });
}

function toSummary({ id, kind, slug, title, status, hasUnpublishedChanges, publishedAt }: StorePageState): StorePageSummary {
  return { id, kind, slug, title, status, hasUnpublishedChanges, publishedAt };
}

/** No clear answer: the change may still have been made. A database that failed to answer the server is a PROVIDER_ERROR (422). */
export const mayHaveWorked = (error: unknown) => !(error instanceof ApiError) || error.status < 400 || error.status >= 500 || error.code === "PROVIDER_ERROR";

export const stampOf = (page: StorePageState | undefined) => (page?.draftUpdatedAt ? new Date(page.draftUpdatedAt).getTime() : 0);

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

  const isOutdated = (page: StorePageState) => stampOf(page) < stampOf(queryClient.getQueryData<StorePageState>(storePageKey(page.id)));
  const refreshAfterError = (error: Error, id: string | null, changesStore: boolean) => {
    void queryClient.invalidateQueries({ queryKey: STORE_PAGES_KEY, exact: true });
    if (!mayHaveWorked(error)) return;
    if (id) void queryClient.invalidateQueries({ queryKey: storePageKey(id), exact: true });
    if (changesStore) refreshStore();
  };

  const onAdded = async (page: StorePageState) => {
    if (isOutdated(page)) return refreshList((list) => list);
    await stopReads(page.id);
    queryClient.setQueryData(storePageKey(page.id), page);
    refreshList((list) => ({
      pages: [...list.pages.filter((item) => item.id !== page.id), toSummary(page)],
      readyMade: list.readyMade.filter((item) => item.kind !== page.kind),
    }));
  };
  const onChanged = async (page: StorePageState) => {
    // Answers can arrive out of order. Checked again after waiting.
    if (isOutdated(page)) return refreshList((list) => list);
    await stopReads(page.id);
    if (isOutdated(page)) return refreshList((list) => list);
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
    onError: (error) => refreshAfterError(error, null, false),
  });
  const saveDraft = useMutation({
    scope: { id: SAVE_SCOPE },
    mutationFn: ({ id, ...input }: Versioned & { content: PageContent; slug: string }) =>
      api<StorePageState>(`${PAGES_URL}/${id}/draft`, { method: "PUT", body: JSON.stringify(input) }),
    onSuccess: onChanged,
    onError: (error, { id }) => refreshAfterError(error, id, false),
  });
  const discard = useMutation({
    mutationFn: ({ id, expectedDraftUpdatedAt }: Versioned) =>
      api<StorePageState>(`${PAGES_URL}/${id}/draft?${new URLSearchParams({ expectedDraftUpdatedAt: expectedDraftUpdatedAt ?? "" })}`, { method: "DELETE" }),
    onSuccess: onChanged,
    onError: (error, { id }) => refreshAfterError(error, id, false),
  });
  const publish = useMutation({
    mutationFn: ({ id, expectedDraftUpdatedAt }: Versioned) =>
      api<StorePageState>(`${PAGES_URL}/${id}/publish`, { method: "POST", body: JSON.stringify({ expectedDraftUpdatedAt }) }),
    onSuccess: onLiveChanged,
    onError: (error, { id }) => refreshAfterError(error, id, true),
  });
  const hide = useMutation({
    mutationFn: (id: string) => api<StorePageState>(`${PAGES_URL}/${id}/hide`, { method: "POST" }),
    onSuccess: onLiveChanged,
    onError: (error, id) => refreshAfterError(error, id, true),
  });
  const duplicate = useMutation({
    mutationFn: (id: string) => api<StorePageState>(`${PAGES_URL}/${id}/duplicate`, { method: "POST" }),
    onSuccess: onAdded,
    onError: (error) => refreshAfterError(error, null, false),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api<{ deleted: true }>(`${PAGES_URL}/${id}`, { method: "DELETE" }),
    onSuccess: async (_, id) => {
      await stopReads(id);
      queryClient.removeQueries({ queryKey: storePageKey(id), exact: true });
      refreshList((list) => {
        const kind = list.pages.find((item) => item.id === id)?.kind ?? "custom";
        return {
          pages: list.pages.filter((item) => item.id !== id),
          readyMade: kind === "custom" ? list.readyMade : [...list.readyMade, { kind, title: READY_MADE_TITLES[kind] }],
        };
      });
      refreshStore();
    },
    onError: (error, id) => refreshAfterError(error, id, true),
  });
  return { create, saveDraft, discard, publish, hide, duplicate, remove };
}
