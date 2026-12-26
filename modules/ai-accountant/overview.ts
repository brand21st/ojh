import type { SupabaseClient } from "@supabase/supabase-js";
import { codFeeNote } from "@/modules/ai-accountant/cod/fee-note";
import { COD_NEEDS_REVIEW, codOutstanding, countReconciliations } from "@/modules/ai-accountant/cod/outstanding";
import { untaxedNote } from "@/modules/ai-accountant/gst-note";
import { itemsMissingRate, loadItemsTodo } from "@/modules/ai-accountant/items";
import { parseUpdateState } from "@/modules/ai-accountant/ledger/update-job";
import { istDate, monthPeriod } from "@/modules/ai-accountant/period";
import { loadProfit } from "@/modules/ai-accountant/reports/service";
import { loadAccountingWorkspace } from "@/modules/ai-accountant/settings";

/** This month's profit, COD still with India Post and GST to keep aside, each with what is missing from it. */
export async function loadOverview(supabase: SupabaseClient, organizationId: string) {
  const today = istDate();
  const [year, month] = today.split("-").map(Number);
  const period = monthPeriod(year!, month!);
  const [{ settings, setup }, { pnl }, outstanding, needsReview, todo] = await Promise.all([
    loadAccountingWorkspace(supabase, organizationId),
    loadProfit(supabase, organizationId, period),
    codOutstanding(supabase, organizationId, today),
    countReconciliations(supabase, organizationId, COD_NEEDS_REVIEW),
    loadItemsTodo(supabase, organizationId, today),
  ]);

  const costOf = (key: string) => pnl.directCosts.filter((line) => line.key === key).reduce((sum, line) => sum + line.amountPaise, 0);
  const productCostPaise = costOf("cogs");
  const postagePaise = costOf("shipping_expense");
  const codFeesPaise = costOf("cod_commission");
  const codUnpaidPaise = costOf("cod_shortfall");

  const registered: boolean | null = settings?.gst_registered ?? null;
  // Worked out by the last update, so it may be from an earlier month.
  const estimate = parseUpdateState(settings?.update_state).gst;
  const gst = registered && setup.gstReady && estimate?.month === today.slice(0, 7) ? estimate : null;
  return {
    period,
    /** When the last update finished. Null until the first one has, when the books are still empty. */
    lastSyncedAt: (settings?.last_synced_at as string | null | undefined) ?? null,
    pnl: {
      revenuePaise: pnl.revenuePaise,
      productCostPaise,
      postagePaise,
      codFeesPaise,
      codUnpaidPaise,
      otherCostPaise: pnl.directCostPaise + pnl.operatingPaise - productCostPaise - postagePaise - codFeesPaise - codUnpaidPaise,
      netProfitPaise: pnl.netProfitPaise,
      coverage: pnl.coverage,
      completeness: pnl.completeness,
      notes: [
        ...pnl.notes,
        ...(gst?.ordersUntaxed ? [untaxedNote(pnl.netProfitPaise, gst.ordersUntaxed)] : []),
        ...(outstanding.parcels ? [codFeeNote(pnl.netProfitPaise)] : []),
      ],
    },
    cod: { ...outstanding, needsReview },
    gst: {
      registered,
      /** False until the seller said No, or Yes with a GSTIN. The books are not updated before that. */
      answered: setup.gstReady,
      payablePaise: gst?.payablePaise ?? null,
      ordersMissingRate: gst?.ordersMissingRate ?? 0,
      ordersLeftOut: gst?.ordersLeftOut ?? 0,
      ordersUntaxed: gst?.ordersUntaxed ?? 0,
    },
    todo: {
      itemsMissingCost: todo.missingCost,
      ordersCovered: todo.ordersMissingCost,
      itemsMissingRate: itemsMissingRate(settings, todo),
    },
  };
}

export type Overview = Awaited<ReturnType<typeof loadOverview>>;
