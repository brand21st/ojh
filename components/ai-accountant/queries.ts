import type { QueryClient } from "@tanstack/react-query";
import type { FeatureKey } from "@/components/ai-accountant/features";
import { ITEMS_KEY, loadItems } from "@/components/ai-accountant/item-cost-store";
import { presetPeriods, qs, type Period } from "@/components/ai-accountant/shared";
import { api } from "@/lib/hooks/use-api";

const BASE = "/api/v1/ai-accountant";

/** What each page asks for. The tabs use the same ones to load a page before it is opened. */
export const books = <T>(key: ReadonlyArray<string | number | undefined>, path: string) => ({
  queryKey: ["ai-accountant", ...key],
  queryFn: () => api<T>(`${BASE}${path}`),
});
export const overviewQuery = <T>() => books<T>(["overview"], "");
export const yearQuery = <T>({ from, to }: Period) => books<T>(["pnl", from, to], `/reports/pnl${qs({ from, to })}`);
export const threadsQuery = <T>() => books<T>(["threads"], "/assistant/threads");
export const reportQuery = <T>(tab: "pnl" | "cashflow" | "balance", { from, to }: Period) =>
  books<T>(["report", tab, from, to], tab === "balance" ? `/reports/balance${qs({ asOf: to })}` : `/reports/${tab}${qs({ from, to })}`);
export const journalQuery = <T>({ from, to }: Period, page: number) => books<T>(["journal", from, to, page], `/journal${qs({ from, to, page, pageSize: 50 })}`);
export const spendingQuery = <T>(tab: "expenses" | "purchases", { from, to }: Period) => books<T>([tab, from, to], `/${tab}${qs({ from, to })}`);
export const codQuery = <T>(status: string) => books<T>(["cod", status], `/cod${qs({ status })}`);
export const exportsQuery = <T>(latest?: string) => books<T>(["exports", latest], "/exports");
export const settingsQuery = <T>() => books<T>(["settings"], "/settings");

/** Loads what a tab shows first, unless that was loaded in the last minute. A failure is left to the page. */
export function warmTab(client: QueryClient, key: FeatureKey) {
  const { this_month: month, this_fy: year } = presetPeriods();
  switch (key) {
    case "overview":
      return client.prefetchQuery(overviewQuery());
    case "assistant":
      return client.prefetchQuery(threadsQuery());
    case "products":
      return client.prefetchQuery({ queryKey: ITEMS_KEY, queryFn: loadItems });
    case "reports":
      return client.prefetchQuery(reportQuery("pnl", year));
    case "ledger":
      return client.prefetchQuery(journalQuery(month, 1));
    case "expenses":
      return client.prefetchQuery(spendingQuery("expenses", month));
    case "cod":
      return client.prefetchQuery(codQuery(""));
    case "exports":
      return client.prefetchQuery(exportsQuery());
    case "settings":
      return client.prefetchQuery(settingsQuery());
    case "gst":
      return undefined;
  }
}
