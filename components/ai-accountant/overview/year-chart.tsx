"use client";

import { useEffect } from "react";
import dynamic from "next/dynamic";
import { useQuery } from "@tanstack/react-query";
import { CalendarRange } from "lucide-react";
import { Tile } from "@/components/ai-accountant/look";
import { yearQuery } from "@/components/ai-accountant/queries";
import { Amount, LoadFailed, countOf, istToday, presetPeriods } from "@/components/ai-accountant/shared";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatNumber } from "@/lib/format";
import type { profitAndLoss } from "@/modules/ai-accountant/reports/service";

type Year = Pick<Awaited<ReturnType<typeof profitAndLoss>>, "coverage" | "completeness" | "series">;

function NoBars() {
  return <p className="py-10 text-center text-sm text-muted">The chart could not be loaded. The table has the same figures.</p>;
}
/** The chart library is large, so the rest of the page does not wait for it. */
const loadBars = () => import("@/components/ai-accountant/overview/year-bars").catch(() => ({ default: NoBars }));
const YearBars = dynamic(loadBars, { ssr: false, loading: () => <Skeleton className="h-full w-full" /> });
const COLUMNS = ["Sales", "Costs", "Profit"] as const;

/** Sales, costs and profit of each month so far. Loads by itself, so its failure stays here. */
export function YearChart() {
  const year = useQuery(yearQuery<Year>(presetPeriods().this_fy));
  // Together with the figures, not after them.
  useEffect(() => void loadBars(), []);
  const today = istToday();
  const months = year.data?.series.filter((month) => month.from <= today);
  const coverage = year.data?.coverage;
  const missing = coverage ? coverage.orders - coverage.costed : 0;

  return (
    <Card className="h-full">
      <section aria-labelledby="year-heading" className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 id="year-heading" className="flex items-center gap-2.5 text-sm font-semibold text-ink">
            <Tile icon={CalendarRange} tone="blue" />
            This financial year
          </h2>
          {months?.length && year.isFetching ? <p className="text-xs text-muted">Loading new figures…</p> : null}
        </div>
        {months?.length ? (
          <>
            <div className="h-64" aria-hidden>
              <YearBars months={months} />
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
                      {COLUMNS.map((name) => (
                        <th key={name} scope="col" className="py-2 pl-3 text-right font-medium">{name}</th>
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
