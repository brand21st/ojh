import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError } from "@/lib/logger";
import { extractIndiaMobileDigits } from "@/lib/phone/india-whatsapp";
import { createAdminClient } from "@/lib/supabase/admin";
import { storefrontOnlinePaymentProvider } from "@/modules/merchant-payments/checkout";
import { normalizeDelivery } from "../delivery";
import { businessAddressLines, policyBodyForSlug } from "../footer";
import { loadStoreFooterContext } from "../footer-context";
import type { LayoutSection } from "../layout/schema";
import { factsForSections, sectionsNeedFacts, type Coverage, type StoreFacts } from "./facts";

function coverage(count: number, total: number): Coverage {
  if (!count) return "none";
  return count >= total ? "all" : "some";
}

/** Throws when anything can't be read: a default here would publish a wrong answer to shoppers. */
export async function loadStoreFacts(supabase: SupabaseClient, organizationId: string): Promise<StoreFacts> {
  const failed = (source: string, message?: string) => {
    logError("storefront.facts.read_failed", { organizationId, source, message });
    return new AppError(ERROR_CODES.PROVIDER_ERROR, "Could not load store details. Try again.");
  };
  const products = () =>
    supabase.from("products").select("id", { count: "exact", head: true }).eq("organization_id", organizationId).eq("active", true).eq("store_visible", true);
  const count = async (query: ReturnType<typeof products>) => {
    const { count: found, error } = await query;
    // A failed HEAD request can lose its error, so a missing count is a failure too.
    if (error || found == null) throw failed("products", error?.message);
    return found;
  };

  const [context, settings, total, cod, prepaid, codAdvance, provider] = await Promise.all([
    loadStoreFooterContext(supabase, organizationId, { throwOnError: true }).catch((error: { message?: string }) => {
      throw failed("profile", error.message);
    }),
    supabase.from("storefront_settings").select("delivery").eq("organization_id", organizationId).maybeSingle(),
    count(products()),
    count(products().eq("cod_enabled", true)),
    count(products().eq("prepaid_enabled", true)),
    count(products().eq("cod_enabled", true).gt("cod_advance_percent", 0)),
    // Only the service role can read gateway settings.
    storefrontOnlinePaymentProvider(createAdminClient(), organizationId),
  ]);
  if (settings.error) throw failed("delivery", settings.error.message);

  const phone = context.organization?.phone?.trim() || null;
  return {
    contact: {
      whatsapp: extractIndiaMobileDigits(phone),
      phone,
      email: context.email,
      addressLines: businessAddressLines(context.organization),
    },
    delivery: normalizeDelivery(settings.data?.delivery),
    cod: coverage(cod, total),
    prepaid: coverage(prepaid, total),
    codAdvance: codAdvance > 0,
    onlinePayment: Boolean(provider),
    returnsPolicy: Boolean(policyBodyForSlug("returns", context.policies)),
  };
}

/** The facts shoppers see in these sections. Null when none are shown or they can't be read: the store then leaves those answers out. */
export async function loadSectionFacts(supabase: SupabaseClient, organizationId: string, sections: LayoutSection[]): Promise<StoreFacts | null> {
  if (!sectionsNeedFacts(sections)) return null;
  try {
    return factsForSections(sections, await loadStoreFacts(supabase, organizationId));
  } catch (error) {
    // loadStoreFacts has already logged the reads it reports itself.
    if (!(error instanceof AppError)) logError("storefront.facts.read_failed", { organizationId, message: (error as Error).message });
    return null;
  }
}
