// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import CustomerOrderLinksPage from "@/app/(site)/dashboard/orders/customer-links/page";

const order = { customerName: "Asha", phone: "9876543210", line1: "1 Road", line2: null, city: "Kochi", state: "Kerala", pincode: "682001", createdAt: "2026-12-23T00:00:00Z", paymentPreference: null };
const pending = [
  { ...order, id: "store", orderNumber: "WA-1", totalAmount: 1080, sourceLabel: "STORE", deliveryLines: [{ label: "Delivery", amount: 50 }, { label: "COD fee", amount: 30 }] },
  { ...order, id: "link", orderNumber: "WA-2", totalAmount: 1000, sourceLabel: "WHATSAPP", deliveryLines: [] },
];
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<object>()),
  api: async () => ({ link: { id: "l", slug: "shop", url: "http://localhost/order/shop", status: "ACTIVE" }, pending, legacy: [] }),
}));

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("names the online store and shows the delivery inside its order total", async () => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><CustomerOrderLinksPage /></QueryClientProvider>));
  await settle();
  expect(host.textContent!.match(/Online store/g)).toHaveLength(1);
  const review = [...host.querySelectorAll("button")].filter((item) => item.textContent!.includes("WA-"));
  await act(async () => review[0].click());
  expect(host.textContent).toMatch(/Order total ₹1,080(\.00)?.*Delivery ₹50(\.00)?.*COD fee ₹30(\.00)?/);
  await act(async () => review[0].click());
  await act(async () => review[1].click());
  expect(host.textContent).toMatch(/Order total ₹1,000/);
  expect(host.textContent).not.toContain("COD fee");
});
