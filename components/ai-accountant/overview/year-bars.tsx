"use client";

import { Bar, BarChart, CartesianGrid, Legend, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { profitAndLoss } from "@/modules/ai-accountant/reports/service";

export type Months = Awaited<ReturnType<typeof profitAndLoss>>["series"];

/** Colours checked for colour blindness and contrast on the light and the dark card. */
const COLOURS =
  "h-full [--chart-sales:#257de0] [--chart-costs:#f47230] [--chart-profit:#00b894] dark:[--chart-sales:#338ced] dark:[--chart-costs:#e76624] dark:[--chart-profit:#00a888]";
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

/** The chart itself, in a file of its own because the chart library is large. */
export default function YearBars({ months }: { months: Months }) {
  return (
    <div className={COLOURS}>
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
            <Bar key={bar.key} dataKey={bar.key} fill={bar.fill} radius={[4, 4, 0, 0]} animationDuration={450} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
