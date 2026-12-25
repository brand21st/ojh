import { z } from "zod";
import { dateArg, dayCount, indiaToday, START_AFTER_END } from "@/modules/ai-connect/dates";
import { defineAiTool } from "@/modules/ai-connect/tools/define";
import { sourceLabel } from "@/modules/dashboard/analytics";

const MAX_DAYS = 366;

type Group = { day: string; source: string; cod: boolean; orders: number; amount: number };
type Sum = { orders: number; amount: number };

/** Adds in paise, so long lists of decimals do not drift. */
function sumOf(groups: Group[]): Sum {
  return {
    orders: groups.reduce((sum, group) => sum + Number(group.orders), 0),
    amount: groups.reduce((sum, group) => sum + Math.round(Number(group.amount) * 100), 0) / 100,
  };
}

function sumsBy(groups: Group[], key: "day" | "source"): [string, Sum][] {
  return [...new Set(groups.map((group) => group[key]))].map((value) => [value, sumOf(groups.filter((group) => group[key] === value))]);
}

export const getRevenueTool = defineAiTool({
  name: "get_revenue",
  title: "Get revenue",
  description:
    "Revenue in rupees for up to 366 Indian days, today by default: the total of orders added in that time, cancelled orders left out, as on the PostBus Analytics page. " +
    "`prepaid` is every order that is not COD, including part-paid and unpaid ones. This is order value, not money received. Set `by_day` for a daily list; days without orders are left out.",
  input: z.object({ from: dateArg.optional(), to: dateArg.optional(), by_day: z.boolean().default(false) }),
  gate: { method: "GET", path: "dashboard/analytics", area: "analytics" },
  run: async ({ db, tenant }, args) => {
    const to = args.to ?? indiaToday();
    const from = args.from ?? to;
    if (from > to) return { error: START_AFTER_END };
    if (dayCount(from, to) > MAX_DAYS) return { error: `Choose ${MAX_DAYS} days or fewer.` };
    const { data, error } = await db.rpc("ai_connect_revenue", {
      p_organization_id: tenant.organizationId,
      p_from: from,
      p_to: to,
    });
    if (error || !Array.isArray(data)) throw new Error(`Could not read revenue: ${error?.message ?? "no answer"}`);
    const groups = data as Group[];
    const all = sumOf(groups);
    return {
      from,
      to,
      currency: "INR",
      total: all.amount,
      orders: all.orders,
      cod: sumOf(groups.filter((group) => group.cod)),
      prepaid: sumOf(groups.filter((group) => !group.cod)),
      by_source: sumsBy(groups, "source")
        .map(([source, sum]) => ({ source: sourceLabel(source), ...sum }))
        .sort((a, b) => b.orders - a.orders || b.amount - a.amount),
      ...(args.by_day ? { by_day: sumsBy(groups, "day").map(([date, sum]) => ({ date, ...sum })) } : {}),
    };
  },
});
