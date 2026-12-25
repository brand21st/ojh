// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeliveryPanel } from "@/components/store-builder/delivery-panel";
import type { DeliverySettings } from "@/modules/storefront/delivery";

const saved: DeliverySettings = { version: 1, charge: 60, freeAbove: 999, codFee: 40 };
let canWrite: boolean;
const mutate = vi.fn();
vi.mock("@/components/store-builder/use-store-builder", () => ({
  useCanEditStore: () => ({ canWrite }),
  useStorefrontSave: () => ({ mutate, isPending: false }),
}));

let host: HTMLDivElement;
let root: Root;
const open = (delivery?: DeliverySettings) => act(async () => root.render(<DeliveryPanel delivery={delivery} />));
const field = (label: string) => document.getElementById([...host.querySelectorAll("label")].find((item) => item.textContent!.startsWith(label))!.htmlFor) as HTMLInputElement;
const save = () => host.querySelector<HTMLButtonElement>("button[type=submit]");
async function type(label: string, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(label), value);
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  canWrite = true;
  mutate.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("shows the saved charges and a live example", async () => {
  await open(saved);
  expect(["Delivery charge", "Free delivery above", "Extra COD fee"].map((label) => field(label).value)).toEqual(["60", "999", "40"]);
  expect(host.textContent).toContain("₹600");
  await type("Delivery charge", "80");
  expect(host.textContent).toContain("₹620");
  await type("Free delivery above", "500");
  expect(host.textContent).toContain("₹540");
});

it("saves all three amounts together, with an empty free delivery amount as none", async () => {
  await open(saved);
  expect(save()!.disabled).toBe(true);
  await type("Free delivery above", "");
  await act(async () => save()!.click());
  expect(mutate.mock.calls[0][0]).toEqual({ delivery: { version: 1, charge: 60, freeAbove: null, codFee: 40 } });
});

it("explains a wrong amount next to its field and does not save", async () => {
  await open(saved);
  await type("Extra COD fee", "9000");
  const input = field("Extra COD fee");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)!.textContent).join(" ")).toContain("Enter ₹5,000 or less.");
  expect(host.querySelector("[role=alert]")!.textContent).toBe("Enter ₹5,000 or less.");
  expect(save()!.disabled).toBe(true);
});

it("is view only without permission", async () => {
  canWrite = false;
  await open();
  expect(field("Delivery charge").disabled).toBe(true);
  expect(save()).toBeNull();
});
