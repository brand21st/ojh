// @vitest-environment happy-dom
/** The builder shows its skeleton until the framed store says it is ready. Here one part of the store is slow to download. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeSection, normalizeStoreLayout } from "@/modules/storefront/layout/schema";
import { marketplaceFixture } from "@/modules/storefront/marketplace-fixture";
import { STORE_PREVIEW_MESSAGE, STORE_PREVIEW_READY } from "@/modules/storefront/preview";
import { StorePreviewFrame } from "./store-preview-frame";

const photo = vi.hoisted(() => {
  let come!: () => void;
  const here = new Promise<void>((resolve) => { come = resolve; });
  return { here, come };
});
vi.mock("./premium-photo-sections", async (original) => { await photo.here; return original(); });
vi.mock("next/dynamic", async () => ({ default: (await import("next/dist/shared/lib/app-dynamic")).default }));

const strip = makeSection("photo_strip", "strip", { photos: ["/a.jpg", "/b.jpg", "/c.jpg"].map((url) => ({ url, alt: "", href: "" })) });
const store = { ...marketplaceFixture, workspace: "demo", layout: normalizeStoreLayout({ sections: [strip, makeSection("catalog", "catalog")] })! };

let host: HTMLDivElement;
let root: Root;
const ownParent = Object.getOwnPropertyDescriptor(window, "parent")!;
const parent = { postMessage: vi.fn() };
const ready = () => parent.postMessage.mock.calls.filter(([data]) => data.type === STORE_PREVIEW_READY).length;
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  parent.postMessage.mockReset();
  Object.defineProperty(window, "parent", { configurable: true, value: parent });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><StorePreviewFrame /></QueryClientProvider>));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Object.defineProperty(window, "parent", ownParent);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("says nothing any more when it is closed while it waits", async () => {
  await act(async () => root.render(null));
  await wait(10_000);
  expect(ready()).toBe(0);
});

it("is ready after 5 seconds without the part, says so once, and still shows the part when it comes", async () => {
  await wait(4_999);
  expect(ready()).toBe(0);
  await wait(1);
  expect(ready()).toBe(1);
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: STORE_PREVIEW_MESSAGE, store }, origin: window.location.origin, source: parent as unknown as Window }));
  });
  expect(host.querySelectorAll("#all-products article").length).toBeGreaterThan(0);
  expect(host.querySelector("#section-strip")).toBeNull();
  photo.come();
  vi.useRealTimers();
  await vi.waitFor(async () => { await act(async () => {}); expect(host.querySelector("#section-strip")).not.toBeNull(); });
  expect(ready()).toBe(1);
});
