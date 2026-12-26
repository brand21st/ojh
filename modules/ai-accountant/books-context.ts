import type { SupabaseClient } from "@supabase/supabase-js";
import { gstinStateCode } from "@/modules/ai-accountant/gst";

export type BooksContext = {
  gstRegistered: boolean;
  /** Sales before this day carry no GST. Null: every sale does. */
  gstRegisteredFrom: string | null;
  merchantState: string | null;
  taxInclusive: boolean;
  /** 0 is a rate; null is none. */
  defaultRateBps: number | null;
  defaultHsn: string | null;
  booksStartDate: string | null;
};

/**
 * Whether the seller has said if GST applies. Until then sales would be posted with the wrong tax,
 * and posted entries cannot be edited, so no update runs.
 */
export function gstAnswered(settings: { gst_registered: boolean | null } | null | undefined, gstin: string | null | undefined) {
  return settings?.gst_registered === false || Boolean(settings?.gst_registered && gstin);
}

export async function loadGstAnswered(supabase: SupabaseClient, organizationId: string) {
  const [settings, registration] = await Promise.all([
    supabase.from("accounting_settings").select("gst_registered").eq("organization_id", organizationId).maybeSingle(),
    supabase.from("gst_registrations").select("gstin").eq("organization_id", organizationId).order("effective_from", { ascending: false }).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const error = settings.error ?? registration.error;
  if (error) throw new Error(error.message, { cause: error });
  return gstAnswered(settings.data, registration.data?.gstin);
}

export async function loadBooksContext(supabase: SupabaseClient, organizationId: string): Promise<BooksContext> {
  const [{ data: settings, error: settingsError }, { data: registration, error: registrationError }] = await Promise.all([
    supabase.from("accounting_settings").select("*").eq("organization_id", organizationId).maybeSingle(),
    supabase
      .from("gst_registrations")
      .select("gstin, state_code")
      .eq("organization_id", organizationId)
      .order("effective_from", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  // Without these, sales would be posted with no GST and could not be edited afterwards.
  const error = settingsError ?? registrationError;
  if (error) throw new Error(error.message, { cause: error });
  return {
    gstRegistered: Boolean(settings?.gst_registered && registration?.gstin),
    gstRegisteredFrom: settings?.gst_registered_from ?? null,
    merchantState: registration?.state_code ?? gstinStateCode(registration?.gstin) ?? null,
    taxInclusive: settings?.tax_inclusive !== false,
    defaultRateBps: settings?.default_rate_bps ?? null,
    defaultHsn: settings?.default_hsn ?? null,
    booksStartDate: settings?.books_start_date ?? null,
  };
}
