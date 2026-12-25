// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STOREFRONT_KEY } from "@/components/store-builder/use-store-builder";
import { STORE_PAGES_KEY, isStalePageError, storePageKey, useStoreFacts, useStorePage, useStorePageMutations, type StorePageList } from "@/components/store-builder/use-store-pages";
import { STALE_PAGE_MESSAGE } from "@/modules/storefront/pages/content";
import type { StorePageState } from "@/modules/storefront/pages/service";

const content = { title: "Sale", sections: [], seoTitle: "", seoDescription: "", showInFooter: false, noindex: false };
const summary = { id: "a", kind: "custom", slug: "sale", title: "Sale", status: "live", hasUnpublishedChanges: false, publishedAt: null } as const;
const state: StorePageState = { ...summary, content, draftUpdatedAt: "2026-12-24T10:00:00.000+00:00", slugLocked: true };
const STAMP = "2026-12-24T09:00:00.000+05:30";
const PAGES = "/api/v1/inventory/storefront/pages";

let client: QueryClient;
let root: Root;
const probe: { current: ReturnType<typeof useStorePageMutations> | null } = { current: null };
let answer: () => Response;
const requests: Array<{ call: string; body: unknown }> = [];
const list = () => client.getQueryData<StorePageList>(STORE_PAGES_KEY)!;
const stale = (key: readonly unknown[]) => client.getQueryState(key)!.isInvalidated;
const run = <T,>(work: () => Promise<T>) => act(work);

function Probe() {
  const value = useStorePageMutations();
  useEffect(() => { probe.current = value; });
  return null;
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  requests.length = 0;
  answer = () => new Response(JSON.stringify({ success: true, data: state }));
  vi.stubGlobal("fetch", vi.fn(async (call: string, init?: RequestInit) => {
    requests.push({ call: `${init?.method} ${call}`, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return answer();
  }));
  client = new QueryClient();
  client.setQueryData(STOREFRONT_KEY, {});
  client.setQueryData(STORE_PAGES_KEY, { pages: [{ ...summary, title: "Old", status: "draft" }], readyMade: [{ kind: "about", title: "About us" }] });
  client.setQueryData(storePageKey("a"), { ...state, title: "Old" });
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("saves the content, address and expected time, and returns the server's state", async () => {
  const saved = await run(() => probe.current!.saveDraft.mutateAsync({ id: "a", content, slug: "sale", expectedDraftUpdatedAt: STAMP }));
  expect(requests).toEqual([{ call: `PUT ${PAGES}/a/draft`, body: { content, slug: "sale", expectedDraftUpdatedAt: STAMP } }]);
  expect(saved).toEqual(state);
  expect(client.getQueryData(storePageKey("a"))).toEqual(state);
  expect(list().pages).toEqual([summary]);
  expect(stale(STORE_PAGES_KEY)).toBe(true);
  expect(stale(STOREFRONT_KEY)).toBe(false);
});

it("publish sends the expected time and refreshes the store settings", async () => {
  await run(() => probe.current!.publish.mutateAsync({ id: "a", expectedDraftUpdatedAt: null }));
  expect(requests).toEqual([{ call: `POST ${PAGES}/a/publish`, body: { expectedDraftUpdatedAt: null } }]);
  expect(client.getQueryData(storePageKey("a"))).toEqual(state);
  expect([stale(STORE_PAGES_KEY), stale(STOREFRONT_KEY)]).toEqual([true, true]);
});

it("discard always sends the expected time, encoded, and empty for null", async () => {
  await run(() => probe.current!.discard.mutateAsync({ id: "a", expectedDraftUpdatedAt: STAMP }));
  await run(() => probe.current!.discard.mutateAsync({ id: "a", expectedDraftUpdatedAt: null }));
  const [first, second] = requests.map(({ call }) => new URL(call.replace("DELETE ", ""), "https://x.test"));
  expect(first.pathname).toBe(`${PAGES}/a/draft`);
  expect(first.searchParams.get("expectedDraftUpdatedAt")).toBe(STAMP);
  expect(second.search).toBe("?expectedDraftUpdatedAt=");
});

it("a deleted page leaves nothing behind, even when a save of it finishes later", async () => {
  let finishSave = () => {};
  const fetchNow = answer;
  vi.stubGlobal("fetch", vi.fn((_: string, init?: RequestInit) => init?.method === "PUT"
    ? new Promise<Response>((resolve) => { finishSave = () => resolve(fetchNow()); })
    : Promise.resolve(new Response(JSON.stringify({ success: true, data: { deleted: true } })))));
  let save: Promise<unknown>;
  await run(async () => { save = probe.current!.saveDraft.mutateAsync({ id: "a", content, slug: "sale", expectedDraftUpdatedAt: null }); });
  await run(() => probe.current!.remove.mutateAsync("a"));
  expect(client.getQueryData(storePageKey("a"))).toBeUndefined();
  expect(list().pages).toEqual([]);
  expect([stale(STORE_PAGES_KEY), stale(STOREFRONT_KEY)]).toEqual([true, true]);
  await run(async () => { finishSave(); await save; });
  expect(client.getQueryData(storePageKey("a"))).toBeUndefined();
  expect(list().pages).toEqual([]);
});

it("a read that started before a change does not replace the newer copy", async () => {
  client.removeQueries({ queryKey: storePageKey("a") });
  let finishRead: (value: unknown) => void = () => {};
  const read = client.fetchQuery({ queryKey: storePageKey("a"), queryFn: () => new Promise((resolve) => { finishRead = resolve; }) }).catch(() => {});
  await run(() => probe.current!.publish.mutateAsync({ id: "a", expectedDraftUpdatedAt: null }));
  finishRead({ ...state, title: "Old" });
  await read;
  expect(client.getQueryData(storePageKey("a"))).toEqual(state);
});

it("tells a conflict from other errors and keeps the server's message", async () => {
  const fail = async (message: string) => {
    answer = () => new Response(JSON.stringify({ success: false, message, data: null, errors: [{ code: "CONFLICT" }] }), { status: 409 });
    let caught: unknown;
    await run(async () => { await probe.current!.saveDraft.mutateAsync({ id: "a", content, slug: "sale", expectedDraftUpdatedAt: null }).catch((error) => { caught = error; }); });
    expect((caught as Error).message).toBe(message);
    return isStalePageError(caught);
  };
  expect(await fail(STALE_PAGE_MESSAGE)).toBe(true);
  expect(await fail("Another page already uses that address.")).toBe(false);
  expect(client.getQueryData<StorePageState>(storePageKey("a"))!.title).toBe("Old");
});

it.each([
  ["the connection dropped", () => { throw new TypeError("Failed to fetch"); }],
  ["the server failed", () => new Response("<html>", { status: 504 })],
  ["the database did not answer", () => new Response(JSON.stringify({ success: false, message: "Could not save the page. Try again.", data: null, errors: [{ code: "PROVIDER_ERROR" }] }), { status: 422 })],
])("a change whose answer was lost because %s marks everything it may have changed as out of date", async (_, lost) => {
  answer = lost;
  const input = { id: "a", expectedDraftUpdatedAt: null };
  const works: Array<[boolean, () => Promise<unknown>]> = [
    [false, () => probe.current!.saveDraft.mutateAsync({ ...input, content, slug: "sale" })],
    [false, () => probe.current!.discard.mutateAsync(input)],
    [true, () => probe.current!.publish.mutateAsync(input)],
    [true, () => probe.current!.hide.mutateAsync("a")],
    [true, () => probe.current!.remove.mutateAsync("a")],
  ];
  for (const [live, work] of works) {
    for (const key of [STORE_PAGES_KEY, storePageKey("a"), STOREFRONT_KEY]) client.setQueryData(key, (old: unknown) => ({ ...(old as object) }));
    await run(() => work().catch(() => {}));
    expect([stale(STORE_PAGES_KEY), stale(storePageKey("a")), stale(STOREFRONT_KEY)]).toEqual([true, true, live]);
  }
});

it("a refused change leaves the open page alone", async () => {
  answer = () => new Response(JSON.stringify({ success: false, message: STALE_PAGE_MESSAGE, data: null, errors: [{ code: "CONFLICT" }] }), { status: 409 });
  await run(() => probe.current!.publish.mutateAsync({ id: "a", expectedDraftUpdatedAt: null }).catch(() => {}));
  expect([stale(STORE_PAGES_KEY), stale(storePageKey("a")), stale(STOREFRONT_KEY)]).toEqual([true, false, false]);
});

it("a late answer does not replace a newer copy", async () => {
  const newer = { ...state, title: "Newer", draftUpdatedAt: "2026-12-24T10:00:00.001Z" };
  client.setQueryData(storePageKey("a"), newer);
  client.setQueryData<StorePageList>(STORE_PAGES_KEY, { pages: [{ ...summary, title: "Newer" }], readyMade: [] });
  await run(() => probe.current!.hide.mutateAsync("a"));
  expect(client.getQueryData(storePageKey("a"))).toEqual(newer);
  expect(list().pages[0].title).toBe("Newer");
  expect(stale(STORE_PAGES_KEY)).toBe(true);
});

it("opening a page again reads it again, and isFresh waits for that read", async () => {
  client.setDefaultOptions({ queries: { staleTime: 60_000, retry: false } });
  const seen: Array<[string | undefined, boolean]> = [];
  function Page() {
    const page = useStorePage("a");
    useEffect(() => { seen.push([page.data?.title, page.isFresh]); });
    return null;
  }
  const open = async () => {
    const other = createRoot(document.createElement("div"));
    await act(async () => other.render(<QueryClientProvider client={client}><Page /></QueryClientProvider>));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => other.unmount());
  };
  await open();
  expect(requests.map(({ call }) => call)).toEqual([`undefined ${PAGES}/a`]);
  expect(seen[0]).toEqual(["Old", false]);
  expect(seen.at(-1)).toEqual(["Sale", true]);

  seen.length = 0;
  answer = () => new Response("", { status: 502 });
  await open();
  expect(requests).toHaveLength(2);
  expect(seen.every(([, fresh]) => !fresh)).toBe(true);
});

it("reads the store facts", async () => {
  const facts = { phone: "9876543210" };
  answer = () => new Response(JSON.stringify({ success: true, data: facts }));
  let seen: unknown;
  function Facts() {
    const { data } = useStoreFacts();
    useEffect(() => { seen = data; }, [data]);
    return null;
  }
  await act(async () => root.render(<QueryClientProvider client={client}><Facts /></QueryClientProvider>));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(requests.map(({ call }) => call)).toEqual([`undefined ${PAGES}/facts`]);
  expect(seen).toEqual(facts);
});
