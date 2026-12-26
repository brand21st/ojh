import type { ReactNode } from "react";
import { Meter, type Tone } from "@/components/ai-accountant/look";
import { Amount, countOf } from "@/components/ai-accountant/shared";
import { Card } from "@/components/ui/card";
import type { Overview } from "@/modules/ai-accountant/overview";

/** The name of a row and a bar of how big it is next to the biggest one. */
function RowName({ tone, paise, most, children }: { tone: Tone; paise: number; most: number; children: ReactNode }) {
  return (
    <span className="flex items-center gap-3 sm:gap-6">
      <span className="w-32 shrink-0 sm:w-60">{children}</span>
      {paise ? <Meter tone={tone} share={Math.abs(paise) / most} className="h-2 flex-1" /> : null}
    </span>
  );
}

/**
 * What was added and taken away to get this month's profit. The rows add up to it exactly.
 * `codWaiting`: some COD is not matched to a payment report, the only place COD fees are known from.
 */
export function ProfitBreakdown({ month, pnl, codWaiting }: { month: string; pnl: Overview["pnl"]; codWaiting: boolean }) {
  const missing = pnl.coverage.orders - pnl.coverage.costed;
  const word = pnl.netProfitPaise < 0 ? "loss" : "profit";
  const costs = [
    { label: "Product cost", paise: -pnl.productCostPaise, missing, unknown: missing > 0 && !pnl.productCostPaise ? "Not added yet" : null },
    { label: "Postage", paise: -pnl.postagePaise },
    { label: "COD fees", paise: -pnl.codFeesPaise, unknown: codWaiting && !pnl.codFeesPaise ? "Not known yet" : null },
    ...(pnl.codUnpaidPaise ? [{ label: "COD not paid by India Post", paise: -pnl.codUnpaidPaise }] : []),
    { label: "Other costs", paise: -pnl.otherCostPaise },
  ];
  const most = Math.max(...[pnl.revenuePaise, pnl.netProfitPaise, ...costs.map((row) => row.paise)].map(Math.abs));
  const cell = "whitespace-nowrap py-2 pl-3 text-right tabular-nums";
  return (
    <section aria-labelledby="breakdown-heading" className="space-y-2">
      <h2 id="breakdown-heading" className="text-sm font-semibold text-ink">
        How {month}’s {word} is made up
      </h2>
      <Card className="px-4 py-2">
        <table aria-labelledby="breakdown-heading" className="w-full text-sm text-ink">
          <tbody className="divide-y divide-border">
            <tr>
              <th scope="row" className="py-2 text-left font-normal">
                <RowName tone="blue" paise={pnl.revenuePaise} most={most}>
                  Sales, after returns
                </RowName>
              </th>
              <td className={cell}>
                <Amount paise={pnl.revenuePaise} />
              </td>
            </tr>
            {costs.map((row) => (
              <tr key={row.label}>
                <th scope="row" className="py-2 pr-3 text-left font-normal">
                  <RowName tone="orange" paise={row.paise} most={most}>
                    {row.label}
                    {row.missing ? <span className="block text-xs text-amber-700 dark:text-amber-300">Missing for {countOf(row.missing, "order")}</span> : null}
                  </RowName>
                </th>
                <td className={cell}>{row.unknown ?? <Amount paise={row.paise} />}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <th scope="row" className="py-2 text-left">
                <RowName tone={word === "loss" ? "rose" : "emerald"} paise={pnl.netProfitPaise} most={most}>
                  {word === "loss" ? "Loss" : "Profit"}
                </RowName>
              </th>
              <td className={cell}>
                <Amount paise={pnl.netProfitPaise} />
              </td>
            </tr>
          </tbody>
        </table>
      </Card>
      {codWaiting ? <p className="text-xs text-muted">COD fees are counted only for parcels matched to a payment report.</p> : null}
      <p className="text-xs text-muted">Ads, rent and salaries count only after you add them in Expenses.</p>
    </section>
  );
}
