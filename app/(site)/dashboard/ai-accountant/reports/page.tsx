"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Segmented } from "@/components/ai-accountant/look";
import { reportQuery } from "@/components/ai-accountant/queries";
import { RowsSkeleton } from "@/components/ai-accountant/skeletons";
import { ExportButtons, LoadFailed, Money, Notes, PeriodPicker, TableShell, td, th, usePeriod, type ExportKind } from "@/components/ai-accountant/shared";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

type Line = { code: string; name: string; amountPaise: number };
type Pnl = Warned & {
  revenue: Line[];
  directCosts: Line[];
  operating: Line[];
  revenuePaise: number;
  directCostPaise: number;
  grossProfitPaise: number;
  operatingPaise: number;
  netProfitPaise: number;
};
type Warned = { completeness: string; notes: string[] };
type Cashflow = Warned & { netProfitPaise: number; adjustments: Line[]; operatingPaise: number; investingPaise: number; financingPaise: number; netChangePaise: number; reconciles: boolean };
type Balance = Warned & { assets: Line[]; liabilities: Line[]; equity: Line[]; assetsPaise: number; liabilitiesPaise: number; equityPaise: number; balanced: boolean };

const TABS = [
  { key: "pnl", label: "Profit & loss", exportKind: "PNL" },
  { key: "cashflow", label: "Cash flow", exportKind: "CASHFLOW" },
  { key: "balance", label: "Balance sheet", exportKind: "BALANCE" },
] as const;

function Section({ title, lines, totalPaise }: { title: string; lines: Line[]; totalPaise?: number }) {
  return (
    <>
      <tr>
        <td colSpan={2} className={cn(td, "acct-text font-medium")}>
          {title}
        </td>
      </tr>
      {lines.length ? (
        lines.map((line) => (
          <tr key={`${title}-${line.code}`}>
            <td className={td}>
              <span className="mr-2 text-xs text-muted">{line.code}</span>
              {line.name}
            </td>
            <td className={cn(td, "text-right")}>
              <Money paise={line.amountPaise} />
            </td>
          </tr>
        ))
      ) : (
        <tr>
          <td colSpan={2} className={cn(td, "text-xs text-muted")}>
            Nothing posted
          </td>
        </tr>
      )}
      {totalPaise !== undefined ? <TotalRow label={`Total ${title.toLowerCase()}`} paise={totalPaise} /> : null}
    </>
  );
}

function TotalRow({ label, paise, strong }: { label: string; paise: number; strong?: boolean }) {
  return (
    <tr className={strong ? "acct-track" : undefined}>
      <td className={cn(td, strong ? "font-semibold text-ink" : "font-medium")}>{label}</td>
      <td className={cn(td, "text-right", strong ? "font-semibold" : "font-medium")}>
        <Money paise={paise} />
      </td>
    </tr>
  );
}

function Statement({ children }: { children: React.ReactNode }) {
  return (
    <TableShell>
      <thead>
        <tr>
          <th className={th}>Account</th>
          <th className={cn(th, "text-right")}>Amount</th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </TableShell>
  );
}

export default function ReportsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("pnl");
  const { period, setPeriod } = usePeriod("this_fy");
  const report = useQuery(reportQuery<Pnl & Cashflow & Balance>(tab, period));
  const active = TABS.find((t) => t.key === tab)!;
  const data = report.data;
  const costsMissing = data?.completeness === "INCOMPLETE";
  const profitLabel = costsMissing ? "Net profit (costs missing)" : "Net profit";

  return (
    <Card>
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented label="Report" value={tab} onChange={setTab} options={TABS} />
          <ExportButtons kind={active.exportKind as ExportKind} period={period} />
        </div>
        <PeriodPicker value={period} onChange={setPeriod} />
        <CardTitle className="flex flex-wrap items-center gap-2 pt-1">
          {active.label}
          {costsMissing ? (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">Costs missing</span>
          ) : null}
        </CardTitle>
        <CardDescription>
          {tab === "balance" ? `As at ${period.to}, from all posted entries.` : `${period.from} to ${period.to}, from posted ledger entries.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!data ? (
          report.isError ? (
            <LoadFailed busy={report.isFetching} onRetry={() => void report.refetch()}>
              This report could not be loaded. {report.error.message}
            </LoadFailed>
          ) : (
            <Statement>
              <RowsSkeleton columns={2} rows={8} />
            </Statement>
          )
        ) : tab === "pnl" ? (
          <>
            <Notes notes={data.notes} />
            <Statement>
              <Section title="Revenue" lines={data.revenue} totalPaise={data.revenuePaise} />
              <Section title="Direct costs" lines={data.directCosts} totalPaise={data.directCostPaise} />
              <TotalRow label="Gross profit" paise={data.grossProfitPaise} strong />
              <Section title="Operating expenses" lines={data.operating} totalPaise={data.operatingPaise} />
              <TotalRow label={profitLabel} paise={data.netProfitPaise} strong />
            </Statement>
          </>
        ) : tab === "cashflow" ? (
          <>
            <Notes notes={[...(data.reconciles ? [] : ["Cash flow does not reconcile to cash and bank movement. Check manual entries."]), ...data.notes]} />
            <Statement>
              <TotalRow label={profitLabel} paise={data.netProfitPaise} />
              <Section title="Working capital changes" lines={data.adjustments} />
              <TotalRow label="Cash from operations" paise={data.operatingPaise} strong />
              <TotalRow label="Cash from investing" paise={data.investingPaise} />
              <TotalRow label="Cash from financing (owner)" paise={data.financingPaise} />
              <TotalRow label="Net change in cash and bank" paise={data.netChangePaise} strong />
            </Statement>
          </>
        ) : (
          <>
            <Notes notes={[...(data.balanced ? [] : ["Assets do not equal liabilities plus equity. Update your books from the Overview or check manual entries."]), ...data.notes]} />
            <Statement>
              <Section title="Assets" lines={data.assets} totalPaise={data.assetsPaise} />
              <Section title="Liabilities" lines={data.liabilities} totalPaise={data.liabilitiesPaise} />
              <Section title="Equity" lines={data.equity} totalPaise={data.equityPaise} />
            </Statement>
          </>
        )}
      </CardContent>
    </Card>
  );
}
