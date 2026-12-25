// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { VariantEditorDialog } from "@/app/(site)/dashboard/inventory/variant-editor";
import type { ProductRecord } from "@/types/api";

const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const api = vi.fn();
vi.mock("@/lib/hooks/use-api", () => ({ api: (...args: unknown[]) => api(...args) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const TEE = { id: id(1), name: "Cotton tee", sku: "TEE", price: 499, compareAtPrice: 699, onHand: 10, optionValues: {}, variantPosition: 0, group: null } as unknown as ProductRecord;
const options = [{ name: "Size", values: ["S", "M"] }];
const GROUPED = { ...TEE, group: { id: id(9), name: "Cotton tee", options }, optionValues: { Size: "S" } } as ProductRecord;
const GROUP = {
  id: id(9),
  name: "Cotton tee",
  options,
  variants: [
    { productId: id(1), name: "Tee S", values: { Size: "S" }, sku: "TEE-S", price: 499, compareAtPrice: null, stock: 10 },
    { productId: id(2), name: "Tee M", values: { Size: "M" }, sku: "TEE-M", price: 499, compareAtPrice: null, stock: 4 },
  ],
};

/** The product and group as the server has them now, and every write. */
let server: { product: ProductRecord; group: unknown };
let writes: Array<{ path: string; method: string; body: Record<string, unknown> | undefined }>;
let onWrite: () => Promise<unknown>;

let host: HTMLDivElement;
let root: Root;
const onOpenChange = vi.fn();
const onSaved = vi.fn();
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
async function open(product: ProductRecord, latest: ProductRecord = product) {
  server.product = latest;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <VariantEditorDialog product={product} open onOpenChange={onOpenChange} onSaved={onSaved} returnFocusId="opener" />
      </QueryClientProvider>
    )
  );
  await settle();
}
const all = <T extends Element>(selector: string) => [...document.querySelectorAll<T>(selector)];
const button = (name: string) => {
  const found = all<HTMLButtonElement>("button").filter((item) => (item.getAttribute("aria-label") ?? item.textContent!.trim()) === name);
  if (!found.length) throw new Error(`No button "${name}"`);
  return found[found.length - 1];
};
const click = async (name: string) => { await act(async () => button(name).click()); await settle(); };
const named = (label: string) =>
  (document.querySelector(`input[aria-label="${label}"]`) ??
    document.getElementById(all<HTMLLabelElement>("label").find((item) => item.textContent === label)?.htmlFor ?? "")) as HTMLInputElement;
const group = (label: string) => all<HTMLElement>("[role=group]").find((item) => item.querySelector("p")!.textContent!.replace("(this product)", "") === label)!;
const cell = (row: string, label: string) => {
  const found = [...group(row).querySelectorAll("label")].find((item) => item.textContent === label);
  return found && (document.getElementById(found.htmlFor) as HTMLInputElement);
};
const rowNames = () => all("[role=group] > p").map((item) => item.textContent);
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function addTo(option: string, value: string) {
  await type(named(`Add a value to ${option}`), value);
  await act(async () => { named(`Add a value to ${option}`).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toast.warning.mockReset();
  server = { product: TEE, group: GROUP };
  writes = [];
  onWrite = async () => GROUP;
  api.mockReset();
  api.mockImplementation(async (path: string, init?: RequestInit) => {
    if (!init?.method) return path.includes("variant-groups") ? server.group : server.product;
    writes.push({ path, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return onWrite();
  });
  onOpenChange.mockReset();
  onSaved.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  host.innerHTML = '<button id="opener">Open</button><div></div>';
  root = createRoot(host.lastElementChild!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("turns one product into a group", async () => {
  await open(TEE);
  expect(button("Save 1 variant")).toBeTruthy();
  await addTo("Size", "S, M");
  await click("Add option");
  await addTo("Colour", "Red");
  await addTo("Colour", "Blue");
  expect(rowNames()).toEqual(["S / Red(this product)", "S / Blue", "M / Red", "M / Blue"]);
  await type(cell("M / Blue", "Stock")!, "6");
  await type(cell("S / Red", "Price")!, "450");
  await click("Apply first price to all");
  await click("Remove M / Red");
  await click("Save 3 variants");

  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ path: "/api/v1/inventory/variant-groups", method: "POST" });
  expect(writes[0].body).toEqual({
    baseProductId: id(1),
    name: "Cotton tee",
    options: [{ name: "Size", values: ["S", "M"] }, { name: "Colour", values: ["Red", "Blue"] }],
    variants: [
      { productId: id(1), values: { Size: "S", Colour: "Red" }, sku: "TEE", price: 450, compareAtPrice: 699, stock: 10 },
      { productId: null, values: { Size: "S", Colour: "Blue" }, sku: "TEE-S-BLUE", price: 450, compareAtPrice: 699, stock: 0 },
      { productId: null, values: { Size: "M", Colour: "Blue" }, sku: "TEE-M-BLUE", price: 450, compareAtPrice: 699, stock: 6 },
    ],
    expected: [{ productId: id(1), sku: "TEE", price: 499, compareAtPrice: 699 }],
  });
  expect(onSaved).toHaveBeenCalledOnce();
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it("lets the merchant say which combination this product is, and keeps that row", async () => {
  await open(TEE);
  await addTo("Size", "S, M");
  const select = document.getElementById("variant-own") as HTMLSelectElement;
  await act(async () => {
    select.value = select.options[1].value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(rowNames()).toEqual(["S", "M(this product)"]);
  expect(cell("M", "SKU")!.value).toBe("TEE");
  expect(() => button("Remove M")).not.toThrow();
  expect(group("M").querySelector("button")).toBeNull();
});

it("shows saved stock read-only and lists products before they leave the group", async () => {
  await open(GROUPED);
  expect(cell("M", "Stock")).toBeUndefined();
  expect(group("M").textContent).toContain("Change stock from Adjust stock.");
  const removeM = () => all<HTMLButtonElement>("button[aria-label='Remove M']")[0];
  await act(async () => removeM().click());
  await settle();
  const ask = all<HTMLElement>("[role=dialog]").at(-1)!;
  expect(ask.textContent).toContain("This product stays in Inventory but leaves this group.");
  expect(ask.textContent).toContain("Tee M");
  expect(rowNames()).toHaveLength(2);
  await click("Remove");
  expect(rowNames()).toEqual(["S(this product)"]);
  expect(document.body.textContent).toContain("This product stays in Inventory but leaves this group.");

  await click("Save 1 variant");
  expect(writes[0]).toMatchObject({ path: `/api/v1/inventory/variant-groups/${id(9)}`, method: "PATCH" });
  expect(writes[0].body!.expected).toEqual([
    { productId: id(1), sku: "TEE-S", price: 499, compareAtPrice: null },
    { productId: id(2), sku: "TEE-M", price: 499, compareAtPrice: null },
  ]);
});

it("removes one combination and adds it back", async () => {
  await open(TEE);
  await addTo("Size", "S, M, L");
  await type(cell("L", "Stock")!, "9");
  await act(async () => (group("L").querySelector("button") as HTMLButtonElement).click());
  await settle();
  expect(rowNames()).toEqual(["S(this product)", "M"]);
  expect(document.activeElement!.getAttribute("aria-label")).toBe("Remove M");
  await click("Add combination");
  expect(cell("L", "Stock")!.value).toBe("9");
});

it("explains problems next to the field, focuses the first and does not save", async () => {
  await open(TEE);
  await addTo("Size", "S, M");
  await type(cell("M", "Price")!, "");
  await type(named("Add a value to Size"), "XL");
  await click("Save 2 variants");
  expect(writes).toEqual([]);
  const price = cell("M", "Price")!;
  expect(price.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(price.getAttribute("aria-describedby")!)!.textContent).toBe("Enter a price of 0 or more for every variant.");
  expect(document.body.textContent).toContain("Add this value or clear it before saving.");
  expect(document.activeElement).toBe(named("Add a value to Size"));
  await type(price, "10");
  expect(cell("M", "Price")!.getAttribute("aria-invalid")).toBeNull();
});

it("keeps the form after a server error and points at the taken SKU", async () => {
  onWrite = async () => { throw new Error("The SKU TEE-M is already used by another product."); };
  await open(TEE);
  await addTo("Size", "S, M");
  await click("Save 2 variants");
  expect(document.querySelector("[role=alert]")!.textContent).toBe("The SKU TEE-M is already used by another product.");
  expect(cell("M", "SKU")!.getAttribute("aria-invalid")).toBe("true");
  expect(cell("S", "SKU")!.getAttribute("aria-invalid")).toBeNull();
  expect(rowNames()).toHaveLength(2);
  expect(onOpenChange).not.toHaveBeenCalled();
  await type(cell("S", "Price")!, "500");
  expect(document.querySelector("[role=alert]")).toBeNull();
  expect(cell("M", "SKU")!.getAttribute("aria-invalid")).toBeNull();
});

it("starts from the product as it is now, not from the list", async () => {
  await open(TEE, { ...TEE, price: 550, sku: "TEE-NEW" });
  expect(cell("No sizes or colours yet", "Price")!.value).toBe("550");
  expect(cell("No sizes or colours yet", "SKU")!.value).toBe("TEE-NEW");
});

it("opens the group when the product joined one meanwhile", async () => {
  await open(TEE, GROUPED);
  expect(rowNames()).toEqual(["S(this product)", "M"]);
});

it("asks before a product moves to another combination, and puts everything back with the value", async () => {
  await open(TEE);
  await addTo("Size", "S, M");
  await type(cell("M", "Stock")!, "7");
  await click("Remove S");
  const ask = all<HTMLElement>("[role=dialog]").at(-1)!;
  expect(ask.textContent).toContain("Cotton tee will become M.");
  expect(ask.textContent).toContain("What you typed for M will be lost.");
  await click("Cancel");
  expect(rowNames()).toEqual(["S(this product)", "M"]);
  await click("Remove S");
  await click("Remove");
  expect(rowNames()).toEqual(["M(this product)"]);
  await addTo("Size", "S");
  expect(rowNames()).toEqual(["M", "S(this product)"]);
  expect(cell("M", "Stock")!.value).toBe("7");
});

it("asks before removing an option that has values", async () => {
  await open(TEE);
  await addTo("Size", "S");
  await click("Add option");
  await click("Remove option Colour");
  expect(document.body.textContent).not.toContain("Remove Colour?");
  await click("Add option");
  await addTo("Colour", "Red, Blue");
  await type(cell("S / Blue", "Stock")!, "7");
  await click("Remove option Colour");
  const ask = all<HTMLElement>("[role=dialog]").at(-1)!;
  expect(ask.textContent).toContain("Red and Blue will be removed.");
  expect(ask.textContent).toContain("What you typed for S / Blue will be lost.");
  await click("Remove");
  expect(rowNames()).toEqual(["S(this product)"]);
});

it("lets the merchant place any saved product", async () => {
  await open(GROUPED);
  const choose = (name: string, index: number) => act(async () => {
    const select = document.getElementById(name) as HTMLSelectElement;
    select.value = select.options[index].value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await choose("variant-product", 1);
  expect((document.getElementById("variant-own") as HTMLSelectElement).selectedOptions[0].textContent).toBe("M");
  await choose("variant-own", 0);
  expect(cell("S", "SKU")!.value).toBe("TEE-M");
  expect(cell("M", "SKU")!.value).toBe("TEE-S");
});

it("ungroups after asking", async () => {
  await open(GROUPED);
  await click("Ungroup");
  expect(all<HTMLElement>("[role=dialog]").at(-1)!.textContent).toContain(
    "These 2 products stay in Inventory as separate products, with their prices and stock."
  );
  expect(writes).toEqual([]);
  onWrite = async () => { throw new Error("Could not ungroup these variants. Try again."); };
  await click("Ungroup");
  expect(document.querySelector("[role=alert]")!.textContent).toBe("Could not ungroup these variants. Try again.");
  onWrite = async () => ({ id: id(9) });
  await click("Ungroup");
  await click("Ungroup");
  expect(writes.at(-1)).toEqual({ path: `/api/v1/inventory/variant-groups/${id(9)}`, method: "DELETE", body: undefined });
  expect(onSaved).toHaveBeenCalledOnce();
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it("does not offer to ungroup a product without a group", async () => {
  await open(TEE);
  expect(() => button("Ungroup")).toThrow();
});

it("closes and refreshes when the save worked but could not be loaded again", async () => {
  const message = "These variants were saved, but could not be loaded again. Refresh the page.";
  onWrite = async () => { throw Object.assign(new Error(message), { errors: [{ details: { saved: true } }] }); };
  await open(GROUPED);
  await click("Save 2 variants");
  expect(onSaved).toHaveBeenCalledOnce();
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(toast.warning).toHaveBeenCalledWith(message);
});

it("asks before throwing typed work away, and closes at once when nothing changed", async () => {
  await open(TEE);
  await click("Cancel");
  expect(onOpenChange).toHaveBeenCalledTimes(1);
  await addTo("Size", "S");
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await settle();
  expect(document.body.textContent).toContain("Discard your changes?");
  expect(onOpenChange).toHaveBeenCalledTimes(1);
  await click("Keep editing");
  expect(rowNames()).toEqual(["S(this product)"]);
  await click("Close");
  await click("Discard changes");
  expect(onOpenChange).toHaveBeenCalledTimes(2);
});

it("offers another try when the group cannot be loaded, and returns the focus on close", async () => {
  api.mockRejectedValueOnce(new Error("Could not load these variants. Try again."));
  await open(GROUPED);
  expect(document.querySelector("[role=alert]")!.textContent).toContain("Could not load these variants.");
  await click("Try again");
  expect(rowNames()).toHaveLength(2);
  await act(async () => root.render(null));
  await settle();
  expect(document.activeElement!.id).toBe("opener");
});
