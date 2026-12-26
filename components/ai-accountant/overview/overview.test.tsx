// @vitest-environment happy-dom
import { StrictMode, act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CodPage from "@/app/(site)/dashboard/ai-accountant/cod/page";
import OverviewPage from "@/app/(site)/dashboard/ai-accountant/page";
import ReportsPage from "@/app/(site)/dashboard/ai-accountant/reports/page";
import { AccountantShell, type AccountantStatus } from "@/components/ai-accountant/shell";
import type { Overview } from "@/modules/ai-accountant/overview";

const api = vi.fn();
vi.mock("next/navigation", async (original) => ({ ...(await original<object>()), useRouter: () => ({ prefetch: () => undefined }) }));
vi.mock("@/lib/hooks/use-api", async (original) => ({ ...(await original<object>()), api: (...args: unknown[]) => api(...args) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const NOW = "2026-12-25T05:00:00Z";
const UPDATED = "2026-12-25T00:40:00Z";
const NEWER = "2026-12-25T05:01:00Z";
const POST = "/api/v1/ai-accountant/ledger/sync";
const STATUS = "/api/v1/ai-accountant/status";
const OVERVIEW = "/api/v1/ai-accountant";

const SETTINGS = "/api/v1/ai-accountant/settings";
const COSTS_LINK = "/dashboard/ai-accountant/products?missing=cost";
const RATES_LINK = "/dashboard/ai-accountant/products?missing=rate";
const GST: Overview["gst"] = { registered: true, answered: true, payablePaise: 1_865_000, ordersMissingRate: 0, ordersLeftOut: 0, ordersUntaxed: 0 };

type Pnl = Overview["pnl"];
const pnl = (extra: Partial<Pnl> = {}): Pnl => ({
  revenuePaise: 41_200_055, productCostPaise: 19_000_010, postagePaise: 9_800_000, codFeesPaise: 1_000_005, codUnpaidPaise: 0, otherCostPaise: 2_979_040, netProfitPaise: 8_421_000,
  coverage: { orders: 1203, costed: 1203 }, completeness: "ACTUAL", notes: [], ...extra,
});
const LOSS = pnl({ revenuePaise: 100_000, productCostPaise: 80_000, postagePaise: 40_000, codFeesPaise: 0, otherCostPaise: -500, netProfitPaise: -19_500 });
const EMPTY = pnl({ revenuePaise: 0, productCostPaise: 0, postagePaise: 0, codFeesPaise: 0, otherCostPaise: 0, netProfitPaise: 0, coverage: { orders: 0, costed: 0 } });
const outstanding = (amounts: [number, number, number]): Omit<Overview["cod"], "needsReview"> => ({
  totalPaise: amounts[0] + amounts[1] + amounts[2], parcels: amounts.filter(Boolean).length * 2, over30Paise: amounts[2],
  buckets: (["0-15", "16-30", "30+"] as const).map((bucket, i) => ({ bucket, parcels: amounts[i] ? 2 : 0, amountPaise: amounts[i]! })),
});

/** What the server answers; a test may put an Error in place of any of them. */
let overview: Overview;
let status: AccountantStatus;
let trend: Record<string, unknown>;
let me: { user: { id: string }; organization: { id: string }; role: string; permissions?: string[] };
let queued: boolean | Error;
let answering: Error | null;
let failing: Set<string>;
let client: QueryClient;
let host: HTMLDivElement;
let root: Root;
let orgs = 0;

const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function open(page: ReactNode = <OverviewPage />, mode: "FULL" | "READ_ONLY" = "FULL") {
  await act(async () =>
    root.render(<StrictMode><QueryClientProvider client={client}><AccountantShell accessMode={mode}>{page}</AccountantShell></QueryClientProvider></StrictMode>)
  );
  await settle(10);
}
const calls = (path: string) => api.mock.calls.filter(([url]) => url === path).length;
const text = (node: Element = host) => node.textContent!.replace(/\s+/g, " ");
const region = (heading: string) => {
  const title = [...host.querySelectorAll("h2, h3")].find((node) => node.textContent === heading);
  return title?.closest("article, section") ?? null;
};
const card = (heading: string) => text(region(heading)!);
const line = () => text(host.querySelector('[role="status"]')!);
const button = (name: string) => [...host.querySelectorAll("button")].find((node) => node.textContent!.trim() === name);
async function click(name: string) {
  const target = button(name);
  if (!target || target.disabled) throw new Error(`Cannot press "${name}"`);
  await act(async () => target.click());
  await settle(10);
}
const link = (name: string, within: Element = host) => [...within.querySelectorAll("a")].find((node) => node.textContent!.trim() === name)?.getAttribute("href") ?? null;
const hide = (state: "hidden" | "visible") => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  window.dispatchEvent(new Event("visibilitychange"));
};
const neverUpdated = () => {
  status.lastSyncedAt = null;
  overview.lastSyncedAt = null;
  overview.pnl = EMPTY;
  overview.cod = { ...outstanding([0, 0, 0]), needsReview: 0 };
};
const finish = () => {
  status = { ...status, lastSyncedAt: NEWER, update: { state: "idle" } };
  overview = { ...overview, lastSyncedAt: NEWER, pnl: pnl({ revenuePaise: 41_200_056, netProfitPaise: 8_421_001 }) };
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date(NOW));
  toast.success.mockReset();
  toast.error.mockReset();
  me = { user: { id: "user-1" }, organization: { id: `org-${++orgs}` }, role: "OWNER" };
  queued = true;
  answering = null;
  failing = new Set();
  overview = {
    period: { from: "2026-12-01", to: "2026-12-31", label: "Dec 2026" },
    lastSyncedAt: UPDATED,
    pnl: pnl(),
    cod: { ...outstanding([19_000_000, 0, 0]), needsReview: 0 },
    gst: { ...GST },
    todo: { itemsMissingCost: 0, ordersCovered: 0, itemsMissingRate: 0 },
  };
  status = {
    accessMode: "FULL",
    addon: { status: "ACTIVE", currentPeriodEnd: null },
    quota: { included: 0, used: 0, remaining: 0 },
    gst: { registered: true, answered: true, gstin: "32ABCDE1234F1Z5", needsItemRates: true, chargedFrom: null },
    booksFrom: "2026-04-01",
    lastSyncedAt: UPDATED,
    update: { state: "idle" },
    counts: { activeProducts: 9, productsMissingRate: 0, productsMissingCost: 0, codToReview: 0 },
    setup: { steps: [], done: 4, total: 5 },
  };
  trend = {
    completeness: "ACTUAL", coverage: { orders: 9, costed: 9 },
    series: [
      { month: "Nov 2026", from: "2026-11-01", revenuePaise: 12_345_600, expensePaise: 13_000_000, netProfitPaise: -654_400 },
      { month: "Dec 2026", from: "2026-12-01", revenuePaise: 41_200_000, expensePaise: 32_779_000, netProfitPaise: 8_421_000 },
      { month: "Jan 2027", from: "2027-01-01", revenuePaise: 0, expensePaise: 0, netProfitPaise: 0 },
    ],
  };
  api.mockReset();
  api.mockImplementation(async (path: string) => {
    const base = path.split("?")[0]!;
    if (failing.has(base)) throw new Error("Server is busy.");
    if (base === "/api/v1/me") return me;
    if (base === STATUS) return structuredClone(status);
    if (base === OVERVIEW) return structuredClone(overview);
    if (base === "/api/v1/ai-accountant/reports/pnl") return trend;
    if (base === SETTINGS) {
      if (answering instanceof Error) throw answering;
      status = { ...status, gst: { ...status.gst, registered: false, answered: true }, update: { state: "queued" } };
      overview = { ...overview, gst: { ...overview.gst, registered: false, answered: true, payablePaise: null } };
      return {};
    }
    if (base === POST) {
      if (queued instanceof Error) throw queued;
      if (queued) status = { ...status, update: { state: "queued" } };
      return { queued };
    }
    throw new Error(`Unexpected request ${path}`);
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000, refetchOnWindowFocus: false } } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the three answers", () => {
  it("shows missing cost count beside profit", async () => {
    overview.pnl = pnl({ coverage: { orders: 1203, costed: 791 }, completeness: "INCOMPLETE" });
    await open();
    const profit = region("Profit so far")!;
    expect(text(profit)).toContain("₹84,210.00");
    expect(text(profit)).toContain("Costs missing for 412 of 1,203 orders");
    expect(text(profit)).toContain("Your real profit is lower.");
    expect(link("Add costs", profit)).toBe(COSTS_LINK);
  });

  it("says when every order has a cost", async () => {
    overview.cod = { ...outstanding([0, 0, 0]), needsReview: 0 };
    await open();
    expect(card("Profit so far")).toContain("Every order has a product cost");
    expect(card("Profit so far")).not.toContain("missing");
  });

  it.each([
    ["profit", pnl(), "Profit so far", "your real profit may be a little lower"],
    ["loss", LOSS, "Loss so far", "your real loss may be a little bigger"],
  ])("does not call a %s complete while COD fees are not all counted", async (_word, figures, title, warning) => {
    overview.pnl = figures;
    await open();
    const profit = region(title)!;
    expect(text(profit)).toContain(`COD fees are not all counted yet, so ${warning}.`);
    expect(text(profit)).not.toContain("Every order has a product cost");
    expect(link("Upload payment report", profit)).toBe("/dashboard/ai-accountant/cod");
  });

  it("warns about missing costs before COD fees", async () => {
    overview.pnl = pnl({ coverage: { orders: 5, costed: 4 }, completeness: "INCOMPLETE" });
    await open();
    expect(card("Profit so far")).toContain("Costs missing for 1 of 5 orders");
    expect(card("Profit so far")).not.toContain("COD fees");
  });

  it("says when profit may be too high because orders have no GST rate", async () => {
    overview.gst = { ...GST, ordersUntaxed: 38 };
    await open();
    expect(card("Profit so far")).toContain("Your profit may be too high because 38 orders have no GST rate.");
    expect(card("Profit so far")).not.toContain("COD fees");
    expect(card("Profit so far")).not.toContain("Every order has a product cost");
    expect(link("Set GST rates", region("Profit so far")!)).toBe(RATES_LINK);

    overview.pnl = pnl({ ...LOSS, coverage: { orders: 5, costed: 4 }, completeness: "INCOMPLETE" });
    await act(async () => client.invalidateQueries());
    await settle(10);
    const both = card("Loss so far");
    expect(both).toContain("Your loss may be bigger because 38 orders have no GST rate.");
    expect(both.indexOf("Costs missing")).toBeLessThan(both.indexOf("GST rate"));
  });

  it("names a loss and gives it a minus sign", async () => {
    overview.pnl = { ...LOSS, coverage: { orders: 4, costed: 3 }, completeness: "INCOMPLETE" };
    await open();
    expect(region("Profit so far")).toBeNull();
    expect(card("Loss so far")).toContain("−₹195.00");
    expect(card("Loss so far")).toContain("minus ₹195.00");
    expect(card("Loss so far")).toContain("Your real loss is bigger.");
    expect(region("How December’s loss is made up")).not.toBeNull();
  });

  it("shows COD as not matched yet, with what is over 30 days old", async () => {
    overview.cod = { ...outstanding([19_000_000, 0, 4_120_000]), needsReview: 0 };
    await open();
    const cod = region("COD still with India Post")!;
    expect(text(cod)).toContain("₹2,31,200.00");
    expect(text(cod)).toContain("Not matched to a payment report yet");
    expect(text(cod)).toContain("₹41,200.00 is over 30 days old");
    expect(link("Upload payment report", cod)).toBe("/dashboard/ai-accountant/cod");
  });

  it("does not mention old COD when there is none", async () => {
    await open();
    expect(card("COD still with India Post")).not.toContain("over 30 days");
  });

  it("never shows a GST amount before registration is known", async () => {
    // Even if the server sent one.
    overview.gst = { ...GST, registered: null, answered: false };
    await open();
    const gst = region("Keep aside for GST")!;
    expect(text(gst)).not.toContain("₹");
    expect(link("Tell us if you have a GSTIN", gst)).toBe("/dashboard/ai-accountant/settings#gst");
  });

  it("shows no GST amount when not registered, or before it is worked out", async () => {
    overview.gst = { ...GST, registered: false, payablePaise: null };
    await open();
    expect(card("Keep aside for GST")).toContain("Not registered for GST");
    expect(card("Keep aside for GST")).not.toContain("₹");
    overview.gst = { ...GST, payablePaise: null };
    await act(async () => client.invalidateQueries());
    await settle(10);
    expect(card("Keep aside for GST")).toContain("Worked out in the next update");
    expect(card("Keep aside for GST")).not.toContain("₹");
  });

  it("says why orders are left out of the GST amount", async () => {
    overview.gst = { ...GST, ordersMissingRate: 12, ordersLeftOut: 15 };
    await open();
    const gst = () => region("Keep aside for GST")!;
    expect(text(gst())).toContain("₹18,650.00");
    expect(text(gst())).toContain("15 orders are left out of this estimate");
    expect(text(gst())).toContain("12 orders have no GST rate.");
    expect(text(gst())).toContain("3 orders have no delivery state we recognise.");
    expect(link("Set GST rates", gst())).toBe(RATES_LINK);
    overview.gst = { ...GST, ordersLeftOut: 3 };
    await act(async () => client.invalidateQueries());
    await settle(10);
    expect(text(gst())).toContain("3 orders are left out of this estimate");
    expect(text(gst())).toContain("3 orders have no delivery state we recognise.");
    expect(text(gst())).not.toContain("GST rate");
    expect(gst().querySelector("a")).toBeNull();
  });
});

describe("loading and failing", () => {
  it.each([OVERVIEW, STATUS])("never shows ₹0 when %s cannot be loaded", async (path) => {
    failing.add(path);
    if (path === STATUS) neverUpdated();
    await open();
    expect(text()).not.toContain("₹0");
    if (path === OVERVIEW) {
      expect(text(host.querySelector('[role="alert"]')!)).toContain("Your books could not be loaded. Server is busy.");
      failing.clear();
      await click("Try again");
      expect(card("Profit so far")).toContain("₹84,210.00");
    }
  });

  it("shows no amount while loading", async () => {
    api.mockImplementation(() => new Promise(() => undefined));
    await open();
    expect(text()).not.toContain("₹");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps the last figures and says they could not be refreshed", async () => {
    await open();
    failing.add(OVERVIEW);
    await act(async () => client.invalidateQueries());
    await settle(10);
    expect(card("Profit so far")).toContain("₹84,210.00");
    expect(text()).toContain("These figures could not be refreshed.");
  });

  it("does not present the empty books as the first figures when they fail to load after the update", async () => {
    neverUpdated();
    await open();
    finish();
    failing.add(OVERVIEW);
    await settle(5_000);
    await settle(10);
    expect(text()).not.toContain("₹0");
    expect(text(host.querySelector('[role="alert"]')!)).toContain("could not be loaded");
  });
});

describe("the update line", () => {
  it("shows when the books were updated, and nothing polls", async () => {
    await open();
    expect(line()).toMatch(/^Updated 25 Dec 2026/);
    const before = api.mock.calls.length;
    await settle(60_000);
    expect(api.mock.calls.length).toBe(before);
  });

  it("asks for nothing twice on the first load, and for the chart last", async () => {
    await open();
    expect(calls(OVERVIEW)).toBe(1);
    expect(calls(STATUS)).toBe(1);
    const paths = api.mock.calls.map(([path]) => String(path).split("?")[0]);
    expect(paths.at(-1)).toBe("/api/v1/ai-accountant/reports/pnl");
    expect(paths).toHaveLength(4);
  });

  it("checks every 5 seconds while updating, then refreshes everything once and stops", async () => {
    status.update = { state: "running", startedAt: NOW };
    await open();
    expect(line()).toBe("Updating your books…");
    expect(button("Update now")!.disabled).toBe(true);
    await settle(5_000);
    await settle(5_000);
    expect(calls(STATUS)).toBe(3);
    expect(calls(OVERVIEW)).toBe(1);
    finish();
    await settle(5_000);
    await settle(10);
    expect(calls(OVERVIEW)).toBe(2);
    expect(card("Profit so far")).toContain("₹84,210.01");
    const before = api.mock.calls.length;
    await settle(60_000);
    expect(api.mock.calls.length).toBe(before);
  });

  it("does not poll while the tab is hidden", async () => {
    status.update = { state: "running", startedAt: NOW };
    await open();
    hide("hidden");
    await settle(30_000);
    expect(calls(STATUS)).toBe(1);
    hide("visible");
    await settle(5_000);
    expect(calls(STATUS)).toBeGreaterThan(1);
  });

  it("shows the old date after a failed update", async () => {
    status.update = { state: "running", startedAt: NOW };
    await open();
    status = { ...status, update: { state: "failed", startedAt: NOW } };
    await settle(5_000);
    expect(line()).toMatch(/^Last update failed\. Figures are from 25 Dec 2026/);
    expect(card("Profit so far")).toContain("₹84,210.00");
    const before = calls(STATUS);
    await settle(60_000);
    expect(calls(STATUS)).toBe(before);
    expect(button("Try again")).toBeDefined();
  });

  it("keeps checking after Try again when an update was already waiting", async () => {
    status.update = { state: "failed", startedAt: UPDATED };
    queued = false;
    await open();
    await click("Try again");
    expect(calls(POST)).toBe(1);
    expect(line()).toBe("Updating your books…");
    await settle(20_000);
    expect(line()).toBe("Updating your books…");
    finish();
    await settle(5_000);
    await settle(10);
    expect(line()).toMatch(/^Updated 25 Dec 2026/);
    expect(card("Profit so far")).toContain("₹84,210.01");
  });

  it("stops checking after 3 minutes when nothing changes", async () => {
    status.update = { state: "failed", startedAt: UPDATED };
    queued = false;
    await open();
    await click("Try again");
    await settle(180_000);
    await settle(10);
    expect(line()).toBe("Still waiting to start. You can leave this page.");
    const before = calls(STATUS);
    await settle(60_000);
    expect(calls(STATUS)).toBe(before);
    expect(button("Try again")!.disabled).toBe(false);
  });

  it("shows a second failure after Try again", async () => {
    status.update = { state: "failed", startedAt: UPDATED };
    await open();
    await click("Try again");
    expect(line()).toBe("Updating your books…");
    status = { ...status, update: { state: "failed", startedAt: UPDATED } };
    await settle(5_000);
    expect(line()).toContain("Last update failed.");
  });

  it("says when the update could not be queued", async () => {
    queued = new Error("Server is busy.");
    await open();
    await click("Update now");
    expect(toast.error).toHaveBeenCalledWith("Server is busy.");
    expect(line()).toMatch(/^Updated 25 Dec 2026/);
  });

  it("says when an update takes over 30 minutes", async () => {
    status.update = { state: "running", startedAt: "2026-12-25T04:29:00Z" };
    await open();
    expect(line()).toMatch(/^This is taking longer than usual\. Figures are from 25 Dec 2026/);
    await click("Try again");
    expect(calls(POST)).toBe(1);
  });

  it("says when an update has waited over 30 minutes to start", async () => {
    status.update = { state: "queued", queuedAt: "2026-12-25T04:31:00Z" };
    queued = false;
    await open();
    expect(line()).toBe("Updating your books…");
    await settle(60_000);
    expect(line()).toMatch(/^This is taking longer than usual\. Figures are from 25 Dec 2026/);
    // The same job still waits, so the warning stays.
    await click("Try again");
    expect(calls(POST)).toBe(1);
    await settle(5_000);
    expect(line()).toContain("This is taking longer than usual.");
    expect(button("Try again")!.disabled).toBe(false);
  });

  it("counts a waiting update without a time from when the page first saw it", async () => {
    status.update = { state: "queued" };
    await open();
    await settle(29 * 60_000);
    expect(line()).toBe("Updating your books…");
    await settle(60_000);
    expect(line()).toContain("This is taking longer than usual.");
    // Another update that starts later gets its own 30 minutes.
    status = { ...status, update: { state: "running", startedAt: new Date().toISOString() } };
    await settle(5_000);
    expect(line()).toBe("Updating your books…");
    status = { ...status, update: { state: "queued" } };
    await settle(5_000);
    expect(line()).toBe("Updating your books…");
    // Half an hour of checks takes seconds on a busy machine.
  }, 30_000);

  it("notices a second failure that came before the next check", async () => {
    status.update = { state: "failed", startedAt: UPDATED, failedAt: UPDATED };
    queued = false;
    await open();
    await click("Try again");
    expect(line()).toBe("Updating your books…");
    status = { ...status, update: { state: "failed", startedAt: UPDATED, failedAt: NOW } };
    await settle(5_000);
    expect(line()).toContain("Last update failed.");
  });

  it("says when entries were refused", async () => {
    status.update = { state: "idle", failed: 3 };
    await open();
    expect(line()).toContain("3 entries could not be added");
  });

  it("keeps the figures when only the status cannot be loaded", async () => {
    failing.add(STATUS);
    await open();
    expect(card("Profit so far")).toContain("₹84,210.00");
    expect(line()).toMatch(/^Updated 25 Dec 2026/);
  });
});

describe("the first visit", () => {
  it("queues the first update once", async () => {
    neverUpdated();
    await open();
    expect(calls(POST)).toBe(1);
    expect(text()).toContain("Bringing in your orders");
    expect(text()).not.toContain("₹0");
    await act(async () => root.render(<p>Orders</p>));
    // Even if the state was not saved.
    status.update = { state: "idle" };
    await act(async () => client.invalidateQueries());
    await open();
    expect(calls(POST)).toBe(1);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("shows the figures once they are in, never zeros", async () => {
    neverUpdated();
    await open();
    finish();
    await settle(5_000);
    expect(text()).not.toContain("have not been updated yet");
    await settle(10);
    expect(card("Profit so far")).toContain("₹84,210.01");
  });

  it.each([
    ["a viewer", "VIEWER", "FULL"],
    ["a read-only add-on", "OWNER", "READ_ONLY"],
  ] as const)("does not queue for %s", async (_who, role, mode) => {
    neverUpdated();
    me.role = role;
    await open(<OverviewPage />, mode);
    expect(calls(POST)).toBe(0);
    expect(text()).toContain("Your books have not been updated yet");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(text()).not.toContain("₹0");
    expect(button("Update now")).toBeUndefined();
  });

  it("does not queue again by itself after a failure", async () => {
    neverUpdated();
    status.update = { state: "failed" };
    await open();
    expect(calls(POST)).toBe(0);
    expect(line()).toBe("Last update failed.");
    await click("Try again");
    expect(calls(POST)).toBe(1);
    expect(text()).toContain("Bringing in your orders");
  });

  it("offers Try again when the first update does not start", async () => {
    neverUpdated();
    status.update = { state: "queued", queuedAt: "2026-12-25T04:29:00Z" };
    queued = false;
    await open();
    expect(line()).toBe("This is taking longer than usual.");
    expect(text()).toContain("Bringing in your orders");
    expect(text()).not.toContain("in a few minutes");
    expect(text()).not.toContain("₹0");
    await click("Try again");
    expect(calls(POST)).toBe(1);
  });

  it("does not queue beside an update that is already on its way", async () => {
    neverUpdated();
    status.update = { state: "queued" };
    await open();
    expect(calls(POST)).toBe(0);
    expect(text()).toContain("Bringing in your orders");
  });
});

describe("before the seller has said if GST applies", () => {
  const QUESTION = "Is your business registered for GST?";
  const unanswered = (registered: true | null = null) => {
    overview.gst = { ...GST, registered, answered: false, payablePaise: null };
    status.gst = { registered, answered: false, gstin: null, needsItemRates: false, chargedFrom: null };
  };

  it("the first visit leads with the question, and No starts the update", async () => {
    neverUpdated();
    unanswered();
    await open();
    expect(region(QUESTION)).not.toBeNull();
    expect(text()).not.toContain("₹0");
    expect(text()).not.toContain("Bringing in your orders");
    expect(button("Update now")).toBeUndefined();
    expect(link("Yes", region(QUESTION)!)).toBe("/dashboard/ai-accountant/settings?gst=yes#gst");
    const before = api.mock.calls.length;
    await settle(120_000);
    expect(api.mock.calls.length).toBe(before);
    expect(calls(POST)).toBe(0);

    await click("No");
    expect(api.mock.calls.find(([path]) => path === SETTINGS)![1]).toEqual({ method: "PATCH", body: JSON.stringify({ gstRegistered: false }) });
    expect(region(QUESTION)).toBeNull();
    expect(text()).toContain("Bringing in your orders");
    // The save has started it already.
    expect(calls(POST)).toBe(0);
    finish();
    await settle(5_000);
    await settle(10);
    expect(card("Profit so far")).toContain("₹84,210.01");
  });

  it.each([null, true] as const)("old books show the question above figures that stand still (registered: %s)", async (registered) => {
    unanswered(registered);
    // A job from before the question still waits.
    status.update = { state: "queued", queuedAt: NOW };
    await open();
    expect(text().indexOf(QUESTION)).toBeLessThan(text().indexOf("Profit so far"));
    expect(card("Profit so far")).toContain("₹84,210.00");
    expect(line()).toMatch(/^Figures are from 25 Dec 2026.* They are not updating until you answer the GST question\.$/);
    expect(button("Update now")).toBeUndefined();
    const before = api.mock.calls.length;
    await settle(120_000);
    expect(api.mock.calls.length).toBe(before);
  });

  it("says when No could not be saved", async () => {
    unanswered();
    answering = new Error("Server is busy.");
    await open();
    await click("No");
    expect(toast.error).toHaveBeenCalledWith("Server is busy.");
    expect(region(QUESTION)).not.toBeNull();
    expect(button("No")!.disabled).toBe(false);
  });

  it.each([
    ["a viewer", "VIEWER", "FULL"],
    ["a read-only add-on", "OWNER", "READ_ONLY"],
  ] as const)("%s sees text without buttons", async (_who, role, mode) => {
    neverUpdated();
    unanswered();
    me.role = role;
    await open(<OverviewPage />, mode);
    expect(text(region(QUESTION)!)).toContain("Your books start after this is answered");
    expect(region(QUESTION)!.querySelector("a, button")).toBeNull();
    expect(button("Update now")).toBeUndefined();
  });
});

describe("the to-do list", () => {
  const everything = () => {
    status.update = { state: "failed" };
    overview.todo = { itemsMissingCost: 6, ordersCovered: 398, itemsMissingRate: 4 };
    overview.cod.needsReview = 9;
  };
  const items = () => [...region("To do")!.querySelectorAll("li")].map((node) => text(node));

  it("hides the to-do list when nothing is left", async () => {
    await open();
    expect(region("To do")).toBeNull();
  });

  it("lists the biggest effect first, one action each", async () => {
    everything();
    await open();
    expect(items()).toEqual([
      "Update your books: the last update failedTry again",
      "Add costs for 6 products (covers 398 orders)Add costs",
      "9 COD payments are short or don’t matchReview",
      "Add a GST rate for 4 productsAdd rates",
    ]);
    expect(link("Add costs", region("To do")!)).toBe(COSTS_LINK);
    expect(link("Add rates", region("To do")!)).toBe(RATES_LINK);
  });

  it("asks for GST rates once registered", async () => {
    overview.todo = { itemsMissingCost: 1, ordersCovered: 1, itemsMissingRate: 4 };
    overview.cod.needsReview = 1;
    await open();
    expect(items()).toEqual([
      "Add costs for 1 product (covers 1 order)Add costs",
      "1 COD payment is short or doesn’t matchReview",
      "Add a GST rate for 4 productsAdd rates",
    ]);
  });

  it("offers a viewer nothing that would be refused", async () => {
    everything();
    me.role = "VIEWER";
    await open();
    expect(items()).toHaveLength(4);
    expect(region("To do")!.querySelector("a, button")).toBeNull();
    expect(button("Update now")).toBeUndefined();
    expect(button("Try again")).toBeUndefined();
    expect(link("Upload payment report")).toBeNull();
  });
});

describe("the profit breakdown", () => {
  /** Reads an amount the way it is shown. */
  const paise = (shown: string) => Math.round(Number(shown.replace(/[^\d.]/g, "")) * 100) * (/[−-]/.test(shown) ? -1 : 1);
  const rows = (title: string) =>
    [...region(title)!.querySelectorAll("tr")].map((row) => ({ label: text(row.querySelector("th")!), shown: (row.querySelector("td [aria-hidden]") ?? row.querySelector("td")!).textContent! }));

  it.each([
    ["profit", pnl()],
    ["loss", LOSS],
  ])("adds up to the %s shown", async (word, figures) => {
    overview.pnl = figures;
    await open();
    const all = rows(`How December’s ${word} is made up`);
    expect(all.map((row) => row.label)).toEqual(["Sales, after returns", "Product cost", "Postage", "COD fees", "Other costs", word === "profit" ? "Profit" : "Loss"]);
    const total = all.pop()!;
    expect(all.reduce((sum, row) => sum + paise(row.shown), 0)).toBe(paise(total.shown));
    expect(paise(total.shown)).toBe(figures.netProfitPaise);
    expect(text()).toContain("Ads, rent and salaries count only after you add them in Expenses.");
  });

  it("has a line for COD India Post did not pay, and still adds up", async () => {
    overview.pnl = pnl({ codUnpaidPaise: 118_000, netProfitPaise: 8_303_000 });
    await open();
    const all = rows("How December’s profit is made up");
    expect(all[4]).toEqual({ label: "COD not paid by India Post", shown: "−₹1,180.00" });
    expect(all.slice(0, -1).reduce((sum, row) => sum + paise(row.shown), 0)).toBe(8_303_000);
  });

  it("shows costs of zero without a minus sign", async () => {
    overview.pnl = { ...EMPTY, revenuePaise: 5_000, netProfitPaise: 5_000, coverage: { orders: 1, costed: 1 } };
    overview.cod = { ...outstanding([0, 0, 0]), needsReview: 0 };
    await open();
    const cells = [...region("How December’s profit is made up")!.querySelectorAll("tr")].map((row) => text(row));
    expect(cells).toEqual(["Sales, after returns₹50.00", "Product cost₹0.00", "Postage₹0.00", "COD fees₹0.00", "Other costs₹0.00", "Profit₹50.00"]);
    expect(text()).not.toContain("COD fees are counted only");
  });

  it("does not show COD fees that are not known as ₹0", async () => {
    overview.pnl = pnl({ codFeesPaise: 0, netProfitPaise: 9_421_005 });
    await open();
    const breakdown = region("How December’s profit is made up")!;
    expect(text([...breakdown.querySelectorAll("tr")][3]!)).toBe("COD feesNot known yet");
    expect(text(breakdown)).toContain("COD fees are counted only for parcels matched to a payment report.");
    const known = rows("How December’s profit is made up").filter((row) => row.label !== "COD fees");
    expect(known.slice(0, -1).reduce((sum, row) => sum + paise(row.shown), 0)).toBe(paise(known.at(-1)!.shown));
  });

  it("shows COD fees that are known, and that they are not all", async () => {
    await open();
    expect(rows("How December’s profit is made up")[3]!.shown).toBe("−₹10,000.05");
    expect(card("How December’s profit is made up")).toContain("COD fees are counted only for parcels matched to a payment report.");
  });

  it("does not show product costs nobody has added as ₹0", async () => {
    overview.pnl = pnl({ productCostPaise: 0, netProfitPaise: 27_421_010, coverage: { orders: 5, costed: 0 }, completeness: "INCOMPLETE" });
    await open();
    expect(card("How December’s profit is made up")).toContain("Not added yet");
  });
});

describe("the year chart", () => {
  it("has the same figures as a table, without months to come", async () => {
    await open();
    const table = text(region("This financial year")!.querySelector("table")!);
    expect(table).toContain("Nov 2026₹1,23,456.00₹1,30,000.00−₹6,544.00");
    expect(table).toContain("Dec 2026");
    expect(table).not.toContain("Jan 2027");
    expect(card("This financial year")).not.toContain("costs are missing");
  });

  it("says when some of the year's costs are missing", async () => {
    trend = { ...trend, completeness: "INCOMPLETE", coverage: { orders: 9000, costed: 4000 } };
    await open();
    expect(card("This financial year")).toContain("Product costs are missing for 5,000 of 9,000 orders, so real profit is lower.");
  });

  it("shows quietly that it is loading again after an update", async () => {
    await open();
    expect(card("This financial year")).not.toContain("Loading new figures");
    const answer = api.getMockImplementation()!;
    api.mockImplementation((path: string) => (path.includes("/reports/pnl") ? new Promise(() => undefined) : answer(path)));
    await act(async () => { void client.invalidateQueries(); });
    await settle(10);
    expect(card("This financial year")).toContain("Loading new figures");
    expect(card("This financial year")).toContain("Dec 2026");
  });

  it("does not take the page down when it fails", async () => {
    failing.add("/api/v1/ai-accountant/reports/pnl");
    await open();
    expect(card("Profit so far")).toContain("₹84,210.00");
    expect(card("This financial year")).toContain("The yearly figures could not be loaded.");
    failing.clear();
    await click("Try again");
    expect(card("This financial year")).toContain("Dec 2026");
  });
});

describe("the COD page", () => {
  const COD = "/api/v1/ai-accountant/cod";
  const cod = { reports: [], reconciliations: [], summary: {}, outstanding: outstanding([1_000_000, 200_000, 4_120_000]) };
  it("shows COD by age above the upload area", async () => {
    api.mockImplementation(async (path: string) => (path === COD ? cod : path === STATUS ? status : me));
    await open(<CodPage />);
    const ages = card("COD still with India Post");
    expect(ages).toContain("Up to 15 days₹10,000.002 parcels");
    expect(ages).toContain("16 to 30 days₹2,000.002 parcels");
    expect(ages).toContain("Over 30 days₹41,200.002 parcels");
    expect(ages).toContain("Not matched to a payment report yet");
    expect(text().indexOf("Over 30 days")).toBeLessThan(text().indexOf("Import India Post COD"));
  });
  it("keeps the figures and says so when a refresh fails", async () => {
    let broken = false;
    api.mockImplementation(async (path: string) => { if (path === COD && broken) throw new Error("Server is busy."); return path === COD ? cod : path === STATUS ? status : me; });
    await open(<CodPage />);
    broken = true;
    await act(async () => client.invalidateQueries());
    await settle(10);
    expect(card("COD still with India Post")).toContain("₹41,200.00");
    expect(text(host.querySelector('[role="alert"]')!)).toContain("could not be refreshed");
  });

  it("never shows the rows of the last filter as those of the new one", async () => {
    const row = { id: "r1", status: "RECONCILED", reason: null, expected_cod: 1, reported_cod: 1, variance: 0, resolution_note: null, cod_report_rows: { article_barcode: "EK123456789IN", delivered_on: null, net_amount: 1 } };
    let answer: ((value: unknown) => void) | null = null;
    api.mockImplementation((path: string) => {
      if (path === COD) return Promise.resolve({ ...cod, reconciliations: [row] });
      return path.startsWith(COD) ? new Promise((resolve, reject) => { answer = (value) => (value instanceof Error ? reject(value) : resolve(value)); }) : Promise.resolve(path === STATUS ? status : me);
    });
    await open(<CodPage />);
    expect(text()).toContain("EK123456789IN");
    const select = host.querySelector<HTMLSelectElement>('[aria-label="Status filter"]')!;
    await act(async () => { select.value = "UNMATCHED"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    await settle(10);
    expect(text()).not.toContain("EK123456789IN");
    expect(text()).toContain("Loading rows");
    expect(text()).not.toContain("No rows yet");
    await act(async () => answer!(new Error("Server is busy.")));
    await settle(10);
    expect(text()).not.toContain("EK123456789IN");
    expect(text()).toContain("These rows could not be loaded.");
  });

  it.each([true, false])("says what each decision does when the payment is already recorded: %s", async (recorded) => {
    const row = { id: "r1", status: "NEEDS_REVIEW", reason: recorded ? "duplicate_remittance" : "short_remittance", payment_recorded: recorded, expected_cod: 1, reported_cod: 1, variance: 0, resolution_note: null, cod_report_rows: { article_barcode: "EK123456789IN", delivered_on: null, net_amount: 1 } };
    api.mockImplementation(async (path: string) => (path === COD ? { ...cod, reconciliations: [row] } : path === STATUS ? status : me));
    await open(<CodPage />);
    await click("Resolve");
    const dialog = text(document.querySelector('[role="dialog"]')!);
    const check = recorded ? expect(dialog) : expect(dialog).not;
    check.toContain("The payment for this parcel is already recorded.");
    check.toContain("Write off: ignore this row");
    check.toContain("Accept: record a second payment");
    if (!recorded) expect(dialog).toContain("Write off: record what was paid, the rest as lost");
  });

  it("never shows ₹0 when it cannot be loaded", async () => {
    api.mockImplementation(async (path: string) => { if (path === COD) throw new Error("Server is busy."); return path === STATUS ? status : me; });
    await open(<CodPage />);
    expect(text()).not.toContain("₹0");
    expect(text(host.querySelector('[role="alert"]')!)).toContain("could not be loaded");
  });
});

describe("the reports page", () => {
  it("warns about missing costs on every tab", async () => {
    const notes = ["Product costs are missing for 2 of 3 orders, so your real profit is lower."];
    const statement = {
      revenue: [], directCosts: [], operating: [], adjustments: [], assets: [], liabilities: [], equity: [],
      revenuePaise: 0, directCostPaise: 0, grossProfitPaise: 0, operatingPaise: 0, netProfitPaise: 0, investingPaise: 0, financingPaise: 0, netChangePaise: 0,
      assetsPaise: 0, liabilitiesPaise: 0, equityPaise: 0, reconciles: true, balanced: true, completeness: "INCOMPLETE", notes,
    };
    api.mockImplementation(async (path: string) => (path.includes("/reports/") ? statement : path === STATUS ? status : me));
    await open(<ReportsPage />);
    for (const tab of ["Profit & loss", "Cash flow", "Balance sheet"]) {
      await click(tab);
      expect(text(), tab).toContain(notes[0]!);
      expect(text(host.querySelector("h3")!), tab).toBe(`${tab}Costs missing`);
    }
  });
});

describe("the shell", () => {
  it("has no setup count on Overview", async () => {
    await open();
    expect(text(host.querySelector("nav")!)).not.toContain("4/5");
  });
});
