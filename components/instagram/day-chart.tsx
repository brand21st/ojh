"use client";

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Defined } from "@/components/instagram/defined";
import { dateText, shortDate } from "@/components/instagram/india-time";
import { MEANING } from "@/components/instagram/results";
import { formatNumber } from "@/lib/format";
import type { CampaignDay } from "@/modules/instagram/analytics";

const COLOR = "var(--brand)";
const TICK = { fontSize: 11, fill: "var(--muted)" };

const SERIES = [
  { key: "dms", label: "DMs", meaning: "DMs that this campaign sent on each day. This counts messages, not people." },
  { key: "taps", label: "Taps", meaning: MEANING.taps },
  { key: "orders", label: "Orders", meaning: MEANING.orders },
] as const;

/** A round, even number at or above the highest value, so that its half is a whole number too. */
export function roundTop(highest: number): number {
  for (let unit = 1; ; unit *= 10) {
    const step = [2, 4, 6, 8, 10, 12, 16].find((top) => top * unit >= highest);
    if (step) return step * unit;
  }
}

/**
 * One small chart for each number, above each other with the same days. So nobody has to tell colours apart, and a few
 * orders are not a flat line below hundreds of DMs. Each has its own scale.
 */
export function DayChart({ days }: { days: CampaignDay[] }) {
  return (
    <div className="space-y-4">
      {/* One day is no line. The table is enough. */}
      {(days.length > 1 ? SERIES : []).map(({ key, label, meaning }, index) => {
        const last = index === SERIES.length - 1;
        const top = roundTop(Math.max(...days.map((day) => day[key])));
        return (
          <div key={key}>
            <p className="text-xs font-medium text-foreground">
              <Defined label={label} meaning={meaning} />
            </p>
            <div className={last ? "h-32" : "h-24"} role="group" aria-label={`${label} by day. The table below has the same numbers.`}>
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={days} syncId="instagram-days" margin={{ top: 8, right: 12, left: 0, bottom: last ? 0 : 8 }}>
                  <CartesianGrid stroke="var(--border)" vertical={false} />
                  <XAxis dataKey="day" hide={!last} tick={TICK} tickFormatter={shortDate} axisLine={false} tickLine={false} minTickGap={28} />
                  <YAxis width={40} tick={TICK} ticks={[0, top / 2, top]} interval={0} domain={[0, top]} axisLine={false} tickLine={false} tickFormatter={(value: number) => formatNumber(value)} />
                  <Tooltip
                    separator=" "
                    cursor={{ stroke: "var(--muted)", strokeWidth: 1 }}
                    contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 12, fontSize: 12, padding: "6px 10px" }}
                    itemStyle={{ color: "var(--ink)", fontWeight: 600, padding: 0 }}
                    labelStyle={{ color: "var(--muted)" }}
                    labelFormatter={(day) => dateText(String(day))}
                    formatter={(value) => [formatNumber(Number(value)), label]}
                  />
                  <Area type="linear" dataKey={key} stroke={COLOR} strokeWidth={2} strokeLinejoin="round" fill={COLOR} fillOpacity={0.1} dot={false} activeDot={{ r: 4, stroke: "var(--card)", strokeWidth: 2 }} isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        );
      })}
      <details open={days.length === 1 || undefined} className="rounded-xl border border-border px-4">
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium text-ink">Show these numbers as a table</summary>
        {/* Scrolls by keyboard too. */}
        <div tabIndex={0} role="region" aria-label="Numbers by day" className="mb-4 max-h-80 overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-card text-xs text-muted">
              <tr>
                <th scope="col" className="py-2 text-left font-medium">Day</th>
                {SERIES.map(({ key, label, meaning }) => (
                  <th key={key} scope="col" className="py-2 pl-3 text-right font-medium">
                    <Defined label={label} meaning={meaning} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {[...days].reverse().map((row) => (
                <tr key={row.day}>
                  <th scope="row" className="py-1.5 text-left font-normal">{dateText(row.day)}</th>
                  {SERIES.map(({ key }) => (
                    <td key={key} className="py-1.5 pl-3 text-right tabular-nums">{formatNumber(row[key])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
