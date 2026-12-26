import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { gstAnswered } from "@/modules/ai-accountant/books-context";
import { gstinStateCode } from "@/modules/ai-accountant/gst";
import { queueUpdateAfterSave } from "@/modules/ai-accountant/ledger/update-job";
import { isIsoDate, istDate } from "@/modules/ai-accountant/period";

export const settingsSchema = z.object({
  taxInclusive: z.boolean().optional(),
  fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
  gstRegistered: z.boolean().optional(),
  /** Null: always. Not sent, it stays, or is today when a saved No becomes Yes. */
  gstRegisteredFrom: z.string().refine(isIsoDate, "Enter a valid date.").nullable().optional(),
  gstin: z.string().trim().max(15).optional(),
  legalName: z.string().trim().max(160).optional(),
  costsAcknowledged: z.boolean().optional(),
  defaultRateBps: z.number().int().min(0).max(4000).nullable().optional(),
  defaultHsn: z.string().trim().regex(/^\d{4,8}$/, "HSN/SAC must be 4 to 8 digits.").nullable().optional(),
  booksStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

export async function loadAccountingWorkspace(supabase: SupabaseClient, organizationId: string) {
  const [settingsRead, registrationRead, costsRead] = await Promise.all([
    supabase.from("accounting_settings").select("*").eq("organization_id", organizationId).maybeSingle(),
    supabase
      .from("gst_registrations")
      .select("*")
      .eq("organization_id", organizationId)
      .order("effective_from", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase.from("accounting_item_costs").select("item_key").eq("organization_id", organizationId).limit(1),
  ]);
  const error = settingsRead.error ?? registrationRead.error ?? costsRead.error;
  if (error) throw new Error(error.message, { cause: error });
  const settings = settingsRead.data;
  const registration = registrationRead.data;
  const gstReady = gstAnswered(settings, registration?.gstin);
  const costsReady = Boolean(costsRead.data?.length) || Boolean(settings?.costs_acknowledged);
  return {
    settings,
    registration,
    setup: {
      gstReady,
      costsReady,
      complete: Boolean(settings?.setup_completed) && gstReady,
      booksAccurate: gstReady && costsReady,
    },
  };
}

/** The seller's GSTIN once Yes is saved: the one sent, or the one already stored. */
async function resolveGstin(supabase: SupabaseClient, organizationId: string, sent: string | undefined) {
  const { data: current, error } = await supabase
    .from("gst_registrations")
    .select("gstin")
    .eq("organization_id", organizationId)
    .order("effective_from", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not check your GSTIN. Please try again.");
  const gstin = (sent ?? current?.gstin ?? "").toUpperCase();
  const state = gstinStateCode(gstin);
  if (!state) throw new AppError(ERROR_CODES.VALIDATION_ERROR, gstin ? "GSTIN is invalid." : "Enter your GSTIN.");
  return { gstin, state, isNew: current?.gstin !== gstin };
}

export async function saveAccountingSettings(
  supabase: SupabaseClient,
  organizationId: string,
  raw: unknown
) {
  const body = settingsSchema.parse(raw);
  // Only fields present in the request change; omitted fields keep their stored value.
  const patch: Record<string, unknown> = { organization_id: organizationId, setup_completed: true, updated_at: new Date().toISOString() };
  if (body.taxInclusive !== undefined) patch.tax_inclusive = body.taxInclusive;
  if (body.fiscalYearStartMonth !== undefined) patch.fiscal_year_start_month = body.fiscalYearStartMonth;
  if (body.gstRegistered !== undefined) patch.gst_registered = body.gstRegistered;
  if (body.costsAcknowledged !== undefined) patch.costs_acknowledged = body.costsAcknowledged;
  if (body.defaultRateBps !== undefined) patch.default_rate_bps = body.defaultRateBps;
  if (body.defaultHsn !== undefined) patch.default_hsn = body.defaultHsn;
  if (body.booksStartDate !== undefined) patch.books_start_date = body.booksStartDate;

  if (body.gstRegisteredFrom !== undefined && body.gstRegistered !== false) patch.gst_registered_from = body.gstRegisteredFrom;

  // Yes is worth nothing without a GSTIN, so that is checked and stored before any setting.
  if (body.gstRegistered) {
    const { gstin, state, isNew } = await resolveGstin(supabase, organizationId, body.gstin);
    const stored = await supabase.from("accounting_settings").select("gst_registered").eq("organization_id", organizationId).maybeSingle();
    if (stored.error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not read your settings. Please try again.");
    // Someone who said No before has sales that carried no GST.
    if (stored.data?.gst_registered === false && body.gstRegisteredFrom === undefined) patch.gst_registered_from = istDate();
    if (isNew) {
      // The latest counts, also when the same GSTIN was already saved today.
      const { error } = await supabase.from("gst_registrations").upsert(
        { organization_id: organizationId, gstin, legal_name: body.legalName ?? null, state_code: state, effective_from: istDate(), created_at: new Date().toISOString() },
        { onConflict: "organization_id,gstin,effective_from" }
      );
      if (error) throw new AppError(ERROR_CODES.JOB_FAILED, "Could not save your GSTIN. Please try again.");
    }
  }
  const { error } = await supabase.from("accounting_settings").upsert(patch, { onConflict: "organization_id" });
  if (error) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not save accounting settings.");

  await queueUpdateAfterSave(supabase, organizationId);
  return loadAccountingWorkspace(supabase, organizationId);
}
