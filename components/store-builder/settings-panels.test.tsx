// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { WithStorefront } from "@/components/store-builder/settings-panels";

let query: { data?: unknown; isError: boolean; error: Error | null; refetch: () => void };
vi.mock("@/components/store-builder/use-store-builder", async (original) => ({
  ...(await original<typeof import("@/components/store-builder/use-store-builder")>()),
  useStorefront: () => query,
}));
afterEach(() => vi.unstubAllGlobals());

it("keeps unsaved edits when a background refresh fails, and shows the error only without data", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () => act(async () => root.render(<WithStorefront>{() => <input defaultValue="saved" />}</WithStorefront>));
  query = { data: {}, isError: false, error: null, refetch: () => {} };
  await render();
  host.querySelector("input")!.value = "typed";
  query = { ...query, isError: true, error: new Error("Offline.") };
  await render();
  expect(host.querySelector("input")?.value).toBe("typed");
  query = { ...query, data: undefined };
  await render();
  expect(host.textContent).toContain("Could not load your store settings.");
  await act(async () => root.unmount());
});
