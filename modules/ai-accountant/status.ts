import type { SupabaseClient } from "@supabase/supabase-js";
import { getAddonEntitlement } from "@/modules/addons/entitlements";
import { remainingAssistantQuota } from "@/modules/ai-accountant/assistant/run";
import { COD_NEEDS_REVIEW, countReconciliations } from "@/modules/ai-accountant/cod/outstanding";
import { itemsMissingRate, loadItemsTodo } from "@/modules/ai-accountant/items";
import { booksStart, parseUpdateState } from "@/modules/ai-accountant/ledger/update-job";
import { istDate } from "@/modules/ai-accountant/period";
import { loadAccountingWorkspace } from "@/modules/ai-accountant/settings";

export type SetupStepKey = "gst" | "tax_rates" | "costs" | "sync" | "cod";

export type SetupStep = { key: SetupStepKey; done: boolean };

/** Ordered setup steps; pure so the UI and tests agree on what "set up" means. */
export function setupSteps(input: {
  gstReady: boolean;
  productsMissingRate: number;
  hasDefaultRate: boolean;
  costsReady: boolean;
  lastSyncedAt: string | null;
  codToReview: number;
}): SetupStep[] {
  return [
    { key: "gst", done: input.gstReady },
    { key: "tax_rates", done: input.hasDefaultRate || input.productsMissingRate === 0 },
    { key: "costs", done: input.costsReady },
    { key: "sync", done: Boolean(input.lastSyncedAt) },
    { key: "cod", done: input.codToReview === 0 },
  ];
}

/**
 * Lightweight status for the section header and nav badges: add-on period,
 * assistant quota, setup progress and counts of things that need attention.
 */
export async function loadAccountantStatus(supabase: SupabaseClient, organizationId: string) {
  const [workspace, entitlement, quota, todo, codToReview] = await Promise.all([
    loadAccountingWorkspace(supabase, organizationId),
    getAddonEntitlement(supabase, organizationId),
    remainingAssistantQuota(supabase, organizationId),
    loadItemsTodo(supabase, organizationId, istDate()),
    countReconciliations(supabase, organizationId, COD_NEEDS_REVIEW),
  ]);
  const settings = workspace.settings;
  const productsMissingRate = itemsMissingRate(settings, todo);
  const steps = setupSteps({
    gstReady: workspace.setup.gstReady,
    productsMissingRate,
    hasDefaultRate: settings?.default_rate_bps != null,
    costsReady: workspace.setup.costsReady,
    lastSyncedAt: settings?.last_synced_at ?? null,
    codToReview,
  });
  return {
    addon: {
      status: entitlement?.status ?? "NOT_INSTALLED",
      currentPeriodEnd: entitlement?.current_period_end ?? null,
    },
    quota,
    gst: {
      registered: (settings?.gst_registered as boolean | null | undefined) ?? null,
      answered: workspace.setup.gstReady,
      gstin: (workspace.registration?.gstin as string | undefined) ?? null,
      /** Whether products without a GST rate of their own have none. */
      needsItemRates: Boolean(settings?.gst_registered) && settings?.default_rate_bps == null,
      /** Sales before this day carry no GST. Null: every sale does. */
      chargedFrom: (settings?.gst_registered_from as string | null | undefined) ?? null,
    },
    /** First day of the books. */
    booksFrom: booksStart(settings?.books_start_date, istDate()),
    lastSyncedAt: settings?.last_synced_at ?? null,
    update: parseUpdateState(settings?.update_state),
    counts: {
      /** Products sold in the last 90 days, as are the two counts below. */
      activeProducts: todo.items,
      productsMissingRate,
      productsMissingCost: todo.missingCost,
      codToReview,
    },
    setup: { steps, done: steps.filter((step) => step.done).length, total: steps.length },
  };
}

export type AccountantStatus = Awaited<ReturnType<typeof loadAccountantStatus>>;
