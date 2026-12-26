"use client";

import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Legend, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Amount, LoadFailed, countOf, istToday, presetPeriods, qs } from "@/components/ai-accountant/shared";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatNumber } from "@/lib/format";
import { api } from "@/lib/hooks/use-api";
import type { profitAndLoss } from "@/modules/ai-accountant/reports/service";

type Year = Pick<Awaited<ReturnType<typeof profitAndLoss>>, "coverage" | "completeness" | "series">;

/** Colours checked for colour blindness and contrast on the light and the dark card. */
const COLOURS =
  "[--chart-sales:#257de0] [--chart-costs:#f47230] [--chart-profit:#00b894] dark:[--chart-sales:#338ced] dark:[--chart-costs:#e76624] dark:[--chart-profit:#00a888]";
const BARS = [
  { key: "Sales", fill: "var(--chart-sales)" },
  { key: "Costs", fill: "var(--chart-costs)" },
  { key: "Profit", fill: "var(--chart-profit)" },
] as const;

/** Otherwise they are listed by name. */
const barOrder = (item: { dataKey?: unknown }) => BARS.findIndex((bar) => bar.key === item.dataKey);

const tooltipStyle = { background: "var(--card)", border: "1px solid var(--border)", borderRadius: 12, color: "var(--ink)", fontSize: 12 };
const tick = { fontSize: 11, fill: "var(--muted)" };

const rupees = (value: unknown) => {
  const amount = Number(value);
  return `${amount < 0 ? "−" : ""}₹${Math.abs(amount).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/** ₹50K, ₹4.2L, ₹1.5Cr: short enough for a phone. */
function shortRupees(value: number) {
  const size = Math.abs(value);
  const [divisor, unit] = size >= 1e7 ? [1e7, "Cr"] : size >= 1e5 ? [1e5, "L"] : size >= 1e3 ? [1e3, "K"] : [1, ""];
  return `${value < 0 ? "−" : ""}₹${Number((size / divisor).toFixed(1))}${unit}`;
}

/** Sales, costs and profit of each month so far. Loads by itself, so its failure stays here. */
export function YearChart() {
  const { from, to } = presetPeriods().this_fy;
  const year = useQuery({
    queryKey: ["ai-accountant", "pnl", from, to],
    queryFn: () => api<Year>(`/api/v1/ai-accountant/reports/pnl${qs({ from, to })}`),
  });
  const today = istToday();
  const months = year.data?.series.filter((month) => month.from <= today);
  const coverage = year.data?.coverage;
  const missing = coverage ? coverage.orders - coverage.costed : 0;

  return (
    <Card className="h-full">
      <section aria-labelledby="year-heading" className="space-y-3 p-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="year-heading" className="text-sm font-semibold text-ink">
            This financial year
          </h2>
          {months?.length && year.isFetching ? <p className="text-xs text-muted">Loading new figures…</p> : null}
        </div>
        {months?.length ? (
          <>
            <div className={`h-64 ${COLOURS}`} aria-hidden>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart accessibilityLayer={false} barGap={2} maxBarSize={24} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}
                  data={months.map((row) => ({ month: row.month, Sales: row.revenuePaise / 100, Costs: row.expensePaise / 100, Profit: row.netProfitPaise / 100 }))}
                >
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="month" tick={tick} stroke="var(--border)" tickFormatter={(month: string) => month.split(" ")[0]!} />
                  <YAxis tick={tick} stroke="var(--border)" tickFormatter={shortRupees} width={52} />
                  <ReferenceLine y={0} stroke="var(--muted)" />
                  <Tooltip contentStyle={tooltipStyle} itemStyle={{ color: "var(--ink)" }} cursor={{ fill: "var(--surface-soft)" }} formatter={rupees} itemSorter={barOrder} />
                  <Legend iconSize={10} itemSorter={null} formatter={(name) => <span className="text-xs text-muted">{name}</span>} />
                  {BARS.map((bar) => (
                    <Bar key={bar.key} dataKey={bar.key} fill={bar.fill} radius={[4, 4, 0, 0]} />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
            {year.data!.completeness === "INCOMPLETE" ? (
              <p className="text-sm text-amber-700 dark:text-amber-300">
                {missing ? `Product costs are missing for ${formatNumber(missing)} of ${countOf(coverage!.orders, "order")}, so real profit is lower.` : "Some product costs may be missing, so real profit may be lower."}
              </p>
            ) : null}
            {year.isError ? <p className="text-sm text-amber-700 dark:text-amber-300">The yearly figures could not be refreshed.</p> : null}
            <details>
              <summary className="flex min-h-10 cursor-pointer items-center text-sm font-medium text-brand">Show as a table</summary>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-ink">
                  <thead>
                    <tr className="text-muted">
                      <th scope="col" className="py-2 text-left font-medium">Month</th>
                      {BARS.map((bar) => (
                        <th key={bar.key} scope="col" className="py-2 pl-3 text-right font-medium">{bar.key}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {months.map((row) => (
                      <tr key={row.from}>
                        <th scope="row" className="whitespace-nowrap py-2 text-left font-normal">{row.month}</th>
                        {[row.revenuePaise, row.expensePaise, row.netProfitPaise].map((paise, index) => (
                          <td key={index} className="whitespace-nowrap py-2 pl-3 text-right tabular-nums">
                            <Amount paise={paise} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        ) : year.isError ? (
          <LoadFailed busy={year.isFetching} onRetry={() => void year.refetch()}>
            The yearly figures could not be loaded.
          </LoadFailed>
        ) : year.data ? (
          <p className="py-10 text-center text-sm text-muted">No months to show yet.</p>
        ) : (
          <Skeleton className="h-64 w-full" />
        )}
      </section>
    </Card>
  );
}
