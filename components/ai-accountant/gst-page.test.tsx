// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GstPage from "@/app/(site)/dashboard/ai-accountant/gst/page";
import { AccountantShell } from "@/components/ai-accountant/shell";

const api = vi.fn();
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), useRouter: () => ({ prefetch: () => undefined }) }));
vi.mock("@/lib/hooks/use-api", async (original) => ({ ...(await original<object>()), api: (...args: unknown[]) => api(...args) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const BUTTON = "Use my current GST rates for past orders";
const APPLY = "/api/v1/ai-accountant/gst/apply-rates";
type Gst = { registered: boolean | null; answered: boolean; chargedFrom: string | null };
let gst: Gst;
let role: string;
let answer: { queued: boolean } | Error;
let client: QueryClient;
let host: HTMLDivElement;
let root: Root;

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
async function open(mode: "FULL" | "READ_ONLY" = "FULL") {
  await act(async () => root.render(<QueryClientProvider client={client}><AccountantShell accessMode={mode}><GstPage /></AccountantShell></QueryClientProvider>));
  await settle();
  await settle();
}
const find = (name: string) => [...document.querySelectorAll("button")].find((node) => node.textContent!.trim() === name);
const click = async (name: string) => { await act(async () => find(name)!.click()); await settle(); };
const dialog = () => document.querySelector('[role="dialog"]')?.textContent ?? null;
const sent = () => api.mock.calls.filter(([path]) => path === APPLY);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const fn of Object.values(toast)) fn.mockReset();
  gst = { registered: true, answered: true, chargedFrom: null };
  role = "OWNER";
  answer = { queued: true };
  api.mockReset();
  api.mockImplementation(async (path: string) => {
    if (path === "/api/v1/me") return { user: { id: "user-1" }, organization: { id: "org-1" }, role };
    if (path === APPLY) { if (answer instanceof Error) throw answer; return answer; }
    return {
      accessMode: "FULL", gst: { gstin: null, needsItemRates: false, ...gst }, booksFrom: "2026-04-01", update: { state: "idle" }, lastSyncedAt: null, addon: { status: "ACTIVE", currentPeriodEnd: null },
      quota: { included: 0, used: 0, remaining: 0 }, counts: { activeProducts: 0, productsMissingRate: 0, productsMissingCost: 0, codToReview: 0 }, setup: { steps: [], done: 0, total: 0 },
    };
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("using the current GST rates for past orders", () => {
  it("asks first and says what changes", async () => {
    await open();
    expect(document.querySelector("#rates")!.textContent).toContain(BUTTON);
    await click(BUTTON);
    for (const part of ["1 Apr 2026", "GST and profit of past months change", "already returned keep their GST", "no GST rate are left as they are", "check with your CA"]) expect(dialog()).toContain(part);
    await click("Cancel");
    expect(dialog()).toBeNull();
    expect(sent()).toEqual([]);
    await click(BUTTON);
    await click("Use current rates");
    expect(sent()).toEqual([[APPLY, { method: "POST", body: "{}" }]]);
    expect(dialog()).toBeNull();
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it("never names a day before GST was charged", async () => {
    gst.chargedFrom = "2026-10-15";
    await open();
    await click(BUTTON);
    expect(dialog()).toContain("15 Oct 2026");
    expect(dialog()).not.toContain("1 Apr 2026");
  });

  it("stays open and says so when it fails", async () => {
    answer = new Error("Server is busy.");
    await open();
    await click(BUTTON);
    await click("Use current rates");
    expect(toast.error).toHaveBeenCalledWith("Server is busy.");
    expect(dialog()).not.toBeNull();
  });

  it.each([
    ["is not registered", (): void => { gst.registered = false; }, "FULL"],
    ["has no GSTIN yet", (): void => { gst.answered = false; }, "FULL"],
    ["can only look", (): void => { role = "VIEWER"; }, "FULL"],
    ["has a lapsed add-on", (): void => undefined, "READ_ONLY"],
  ] as const)("is not shown to a seller who %s", async (_name, change, mode) => {
    change();
    await open(mode);
    expect(host.textContent).toContain("GST rates and HSN");
    expect(find(BUTTON)).toBeUndefined();
  });
});
