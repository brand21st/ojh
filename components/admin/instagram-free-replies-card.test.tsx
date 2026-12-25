/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls: Array<{ path: string; body?: unknown }> = [];
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));
vi.mock("@/lib/hooks/use-api", () => ({
  api: vi.fn(async (path: string, init?: { body?: string }) => {
    if (path.startsWith("/api/admin/accounts")) {
      calls.push({ path });
      return { accounts: [{ id: "org-2", name: "Rival" }] };
    }
    if (init?.body) calls.push({ path, body: JSON.parse(init.body) });
    return { everyone: 100, workspaces: [{ organizationId: "org-1", name: "Demo Shop", monthlyReplies: 0 }] };
  }),
}));

import { InstagramFreeRepliesCard, parseFreeReplies } from "./instagram-free-replies-card";

let root: Root;
let host: HTMLElement;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const click = async (name: string) => {
  const button = [...host.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === name || item.textContent === name);
  if (!button) throw new Error(`No button ${name}`);
  await act(async () => button.click());
  await settle();
};
const type = (id: string, value: string) =>
  act(async () => {
    const input = host.querySelector<HTMLInputElement>(`#${id}`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const saves = () => calls.filter(({ body }) => body).map(({ body }) => body);

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls.length = 0;
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><InstagramFreeRepliesCard /></QueryClientProvider>));
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("reads whole numbers from 0 to 10,000 only, and never takes empty for 0", () => {
  expect(["0", " 100 ", "10000"].map(parseFreeReplies)).toEqual([0, 100, 10_000]);
  expect(["", " ", "-1", "1.5", "10001", "1e3", "abc"].map(parseFreeReplies)).toEqual(Array(7).fill(null));
});

it("saves the amount for everyone, and refuses an empty one", async () => {
  await type("ig-free-everyone", "");
  await click("Save");
  expect(saves()).toEqual([]);
  expect(toasts.error).toHaveBeenCalledOnce();
  await type("ig-free-everyone", "40");
  await click("Save");
  expect(saves()).toEqual([{ organizationId: null, monthlyReplies: 40 }]);
});

it("says what a reply costs after the free ones, for both ways to pay", () => {
  expect(host.textContent).toContain("each reply uses 1 AI credit or is paid from the wallet.");
});

it("shows an amount of 0 and lets the workspace go back to the amount for everyone", async () => {
  expect(host.textContent).toContain("0 a month");
  await click("Use the amount for everyone for Demo Shop");
  expect(saves()).toEqual([{ organizationId: "org-1", monthlyReplies: null }]);
});

it("finds a workspace and gives it its own amount", async () => {
  await type("ig-free-search", "riv");
  await click("Find");
  expect(calls[0].path).toContain("q=riv");
  await click("Rival");
  await type("ig-free-one", "0");
  const form = host.querySelector<HTMLInputElement>("#ig-free-one")!.form!;
  await act(async () => form.requestSubmit());
  await settle();
  expect(saves()).toEqual([{ organizationId: "org-2", monthlyReplies: 0 }]);
});
