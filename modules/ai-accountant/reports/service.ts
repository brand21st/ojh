import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { fetchAll } from "@/lib/supabase/fetch-all";
import { ensureChartOfAccounts } from "@/modules/ai-accountant/chart";
import { monthsInPeriod, type Period } from "@/modules/ai-accountant/period";
import {
  buildBalanceSheet,
  buildCashflow,
  buildProfitAndLoss,
  buildTrialBalance,
  type AccountTotal,
  type CostCoverage,
} from "@/modules/ai-accountant/reports/statements";

export async function accountTotals(
  supabase: SupabaseClient,
  organizationId: string,
  range: { from: string | null; to: string | null }
): Promise<AccountTotal[]> {
  await ensureChartOfAccounts(supabase, organizationId);
  return fetchAll<AccountTotal>((from, to) =>
    supabase
      .rpc("accounting_account_totals", { p_org: organizationId, p_from: range.from, p_to: range.to })
      .order("code")
      .range(from, to)
  );
}

/** How many of a period's orders have a product cost. A null date is open. */
async function costCoverage(
  supabase: SupabaseClient,
  organizationId: string,
  range: { from: string | null; to: string | null }
): Promise<CostCoverage> {
  const { data, error } = await supabase.rpc("accounting_cost_coverage", { p_org: organizationId, p_from: range.from, p_to: range.to });
  const row = (data as CostCoverage[] | null)?.[0];
  if (error || !row) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not check which orders have product costs.");
  return { orders: Number(row.orders), costed: Number(row.costed) };
}

/** Account totals of a range and the profit they give, with how many of its orders have a product cost. */
export async function loadProfit(supabase: SupabaseClient, organizationId: string, range: { from: string | null; to: string | null }) {
  const [totals, coverage] = await Promise.all([
    accountTotals(supabase, organizationId, range),
    costCoverage(supabase, organizationId, range),
  ]);
  return { totals, pnl: { ...buildProfitAndLoss(totals, coverage), coverage } };
}

export async function trialBalance(supabase: SupabaseClient, organizationId: string, period: Period) {
  return { period, ...buildTrialBalance(await accountTotals(supabase, organizationId, period)) };
}

export async function profitAndLoss(supabase: SupabaseClient, organizationId: string, period: Period) {
  const { pnl } = await loadProfit(supabase, organizationId, period);
  const months = monthsInPeriod(period).slice(-12);
  const series =
    months.length > 1
      ? await Promise.all(
          months.map(async (month) => {
            const monthPnl = buildProfitAndLoss(await accountTotals(supabase, organizationId, month));
            return {
              month: month.label,
              from: month.from,
              revenuePaise: monthPnl.revenuePaise,
              expensePaise: monthPnl.directCostPaise + monthPnl.operatingPaise,
              netProfitPaise: monthPnl.netProfitPaise,
            };
          })
        )
      : [];
  return { period, ...pnl, series };
}

export async function cashflow(supabase: SupabaseClient, organizationId: string, period: Period) {
  const { totals, pnl } = await loadProfit(supabase, organizationId, period);
  return { period, ...buildCashflow(totals), completeness: pnl.completeness, notes: pnl.notes };
}

export async function balanceSheet(supabase: SupabaseClient, organizationId: string, asOf: string) {
  const { totals, pnl } = await loadProfit(supabase, organizationId, { from: null, to: asOf });
  return { asOf, ...buildBalanceSheet(totals), completeness: pnl.completeness, notes: pnl.notes };
}
