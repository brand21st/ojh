// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InventoryProducts } from "@/app/(site)/dashboard/inventory/products-panel";

const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const options = [{ name: "Size", values: ["S"] }, { name: "Colour", values: ["Red"] }];
const product = { price: 499, compareAtPrice: null, active: true, onHand: 3, imageUrls: [], optionValues: {}, variantPosition: 0, group: null };
const items = [
  { ...product, id: id(1), name: "Mug", sku: "MUG" },
  { ...product, id: id(2), name: "Tee", sku: "TEE", group: { id: id(9), name: "Tee", options }, optionValues: { Size: "S", Colour: "Red" } },
];
const group = { id: id(9), name: "Tee", options, variants: [{ productId: id(2), name: "Tee", values: { Size: "S", Colour: "Red" }, sku: "TEE", price: 499, compareAtPrice: null, stock: 3 }] };

const api = vi.fn(async (path: string) => {
  if (path.includes("variant-groups")) return group;
  if (path === `/api/v1/products/${id(2)}`) return items[1];
  if (path.includes("categories")) return [];
  if (path.includes("storefront")) return { storeUrl: "" };
  return { items, page: 1, pageSize: 20, total: 2 };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/lib/hooks/use-api", async (original) => ({ ...(await original<object>()), api: (path: string) => api(path) }));

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
async function open(canWrite: boolean) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <InventoryProducts canWrite={canWrite} searchParams={new URLSearchParams()} />
      </QueryClientProvider>
    )
  );
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("shows a variant's options and opens its group, then refreshes the products after saving", async () => {
  await open(true);
  const label = document.getElementById(`variants-${id(2)}`)!;
  expect(label.textContent).toBe("S / Red");
  expect(document.getElementById(`variants-${id(1)}`)).toBeNull();
  await act(async () => label.click());
  await settle();
  expect(document.querySelector("[role=dialog]")!.textContent).toContain("S / Red");
  const lists = () => api.mock.calls.filter(([path]) => path.startsWith("/api/v1/products?")).length;
  const before = lists();
  await act(async () => [...document.querySelectorAll("button")].find((item) => item.textContent === "Save 1 variant")!.click());
  await settle();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(lists()).toBeGreaterThan(before);
  expect(document.activeElement).toBe(label);
});

it("shows only the options to people who cannot change products", async () => {
  await open(false);
  expect(host.textContent).toContain("S / Red");
  expect(document.querySelector("[id^=variants-]")).toBeNull();
  expect(host.textContent).not.toContain("Sizes and colours");
});
