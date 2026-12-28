/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
const api = vi.hoisted(() => vi.fn<(url: string) => Promise<unknown>>(() => new Promise(() => {})));
vi.mock("@/lib/hooks/use-api", async (original) => ({
  ...(await original<typeof import("@/lib/hooks/use-api")>()),
  api,
}));

import IndiaPostPage from "@/app/(site)/dashboard/integrations/india-post/page";

let root: Root;
let host: HTMLDivElement;
let client: QueryClient;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  api.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

const saved = { status: "CONNECTED", hasPassword: true, prodConfigured: true, bulkCustomerId: "4001908678", contracts: [], barcodeRanges: [] };

async function open(lastError: string | null) {
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["india-post"], { ...saved, lastError });
  await act(async () => root.render(<QueryClientProvider client={client}><IndiaPostPage /></QueryClientProvider>));
}
const alert = () => host.querySelector('[role="alert"]');
const passwordField = () => host.querySelector<HTMLInputElement>('input[autocomplete="new-password"]');
const verifyCalls = () => api.mock.calls.filter(([url]) => url === "/api/v1/integrations/india-post/verify");

it("shows Connected and no prompt when the login works", async () => {
  await open(null);
  expect(alert()).toBeNull();
  expect(host.textContent).toContain("Connected");
});

it("asks for a new login when India Post refused the saved one, and opens the password field", async () => {
  await open("India Post authentication failed. India Post said: Invalid user credentials");
  expect(alert()?.textContent).toContain("Log in to India Post again");
  expect(host.textContent).not.toContain("Connected");
  expect(passwordField()).toBeNull();
  await act(async () => {
    alert()!.querySelector("button")!.click();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  expect(passwordField()).not.toBeNull();
  expect(document.activeElement).toBe(passwordField());
});

it("does not ask for a new password when India Post switched the login off", async () => {
  await open("India Post authentication failed. India Post said: Realm not enabled");
  expect(alert()?.textContent).toContain("India Post has blocked this login");
  await act(async () => alert()!.querySelector("button")!.click());
  expect(passwordField()).toBeNull();
  expect(verifyCalls()).toHaveLength(1);
});
