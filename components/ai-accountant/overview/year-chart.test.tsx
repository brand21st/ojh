// @vitest-environment happy-dom
import { act, cloneElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { YearChart } from "@/components/ai-accountant/overview/year-chart";

// Nothing has a size here, so the chart is given one.
vi.mock("recharts", async (original) => ({
  ...(await original<object>()),
  ResponsiveContainer: ({ children }: { children: ReactElement<{ width: number; height: number }> }) => cloneElement(children, { width: 600, height: 250 }),
}));
const month = { month: "Apr 2026", from: "2026-04-01", revenuePaise: 500_000, expensePaise: 200_000, netProfitPaise: 300_000 };
vi.mock("@/lib/hooks/use-api", async (original) => ({ ...(await original<object>()), api: async () => ({ coverage: { orders: 1, costed: 1 }, completeness: "ACTUAL", series: [month] }) }));

let host: HTMLDivElement;
let root: Root;
const wait = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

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

it("names sales, costs and profit in the order of the bars", async () => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><YearChart /></QueryClientProvider>));
  await wait();
  await wait();
  const names = (selector: string) => [...host.querySelectorAll(selector)].map((node) => node.textContent);
  expect(names(".recharts-legend-item-text")).toEqual(["Sales", "Costs", "Profit"]);
  await act(async () => {
    host.querySelector(".recharts-wrapper")!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 300, clientY: 100 }));
  });
  await wait();
  expect(names(".recharts-tooltip-item-name")).toEqual(["Sales", "Costs", "Profit"]);
}, 20_000);
