import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { env } from "@/lib/env";
import { lookupPincodeWithAvailability } from "@/lib/india-post/pincode-directory";
import { executeTariff, loadTariffConnection, resolveTariffInput } from "@/modules/india-post/tariff";
import { tariffInputSchema, type TariffQuote } from "@/modules/india-post/tariff-contract";
import type { MerchantApiKeyContext } from "@/modules/merchant-api/auth";
import { MerchantApiError, MERCHANT_ERROR_CODES } from "@/modules/merchant-api/errors";
import { merchantRateSchema } from "@/modules/merchant-api/schema";

function tariffBody(body: z.infer<typeof merchantRateSchema>) {
  return {
    service: body.service,
    destinationPincode: body.destination_pincode,
    weightGrams: body.weight_grams,
    lengthCm: body.length_cm,
    widthCm: body.width_cm,
    heightCm: body.height_cm,
    ...(body.cod_amount != null ? { codAmount: body.cod_amount } : {}),
    ...(body.insurance_value != null ? { insuranceValue: body.insurance_value } : {}),
    ...(body.proof_of_delivery != null ? { proofOfDelivery: body.proof_of_delivery } : {}),
    ...(body.sender_office ? { senderOffice: body.sender_office } : {}),
  };
}

function rateDto(quote: TariffQuote, mode: "live" | "test") {
  return {
    provider: quote.provider,
    mode,
    service: quote.service,
    source_pincode: quote.sourcePincode,
    destination_pincode: quote.destinationPincode,
    weight_grams: quote.physicalWeightGrams,
    chargeable_weight_grams: quote.chargeableWeightGrams,
    currency: quote.currency,
    base_amount: quote.baseTariff,
    cod_charges: quote.codCharges,
    tax_amount: quote.totalTax,
    total_amount: quote.estimatedTotal,
    is_estimate: true,
    calculated_at: quote.calculatedAt,
  };
}

function rateError(error: unknown) {
  if (!(error instanceof AppError)) return error;
  if (error.code === ERROR_CODES.VALIDATION_ERROR) {
    return new MerchantApiError(MERCHANT_ERROR_CODES.VALIDATION_ERROR, error.message);
  }
  if (error.code === ERROR_CODES.RATE_LIMITED) {
    return new MerchantApiError(MERCHANT_ERROR_CODES.RATE_LIMIT_EXCEEDED, error.message, [], 60);
  }
  // Tariff errors carry merchant-safe text such as "Please configure your India Post account."
  return new MerchantApiError(MERCHANT_ERROR_CODES.UPSTREAM_SERVICE_UNAVAILABLE, error.message);
}

export async function quoteMerchantRate(supabase: SupabaseClient, ctx: MerchantApiKeyContext, raw: unknown) {
  const body = merchantRateSchema.parse(raw);
  if (!env.indiaPostTariffQuotesEnabled) {
    throw new MerchantApiError(
      MERCHANT_ERROR_CODES.UPSTREAM_SERVICE_UNAVAILABLE,
      "Shipping rates are not available right now."
    );
  }
  try {
    const connection = await loadTariffConnection(supabase, ctx.organizationId);
    const input = resolveTariffInput(tariffBody(body), connection);
    return rateDto(await executeTariff(supabase, ctx.organizationId, connection, input), "live");
  } catch (error) {
    throw rateError(error);
  }
}

/** Test mode: made-up but repeatable numbers. India Post is not called. */
export function quoteSandboxRate(raw: unknown) {
  const body = merchantRateSchema.parse(raw);
  const parsed = tariffInputSchema.safeParse({ ...tariffBody(body), sourcePincode: "110001" });
  if (!parsed.success) {
    throw new MerchantApiError(
      MERCHANT_ERROR_CODES.VALIDATION_ERROR,
      parsed.error.issues[0]?.message ?? "Enter valid parcel details."
    );
  }
  const input = parsed.data;
  const base = 40 + Math.ceil(input.weightGrams / 500) * 15;
  const cod = input.codAmount ? Math.max(25, Math.round(input.codAmount * 0.02)) : null;
  const tax = Math.round((base + (cod ?? 0)) * 18) / 100;
  return rateDto(
    {
      provider: "INDIA_POST",
      service: input.service,
      articleType: null,
      sourcePincode: input.sourcePincode,
      destinationPincode: input.destinationPincode,
      physicalWeightGrams: input.weightGrams,
      chargeableWeightGrams: input.weightGrams,
      baseTariff: base,
      vasCharges: null,
      codCharges: cod,
      cgst: null,
      sgst: null,
      totalTax: tax,
      estimatedTotal: base + (cod ?? 0) + tax,
      currency: "INR",
      calculatedAt: new Date().toISOString(),
      isEstimate: true,
    },
    "test"
  );
}

export async function lookupMerchantPincode(pincode: string) {
  if (!/^[1-9]\d{5}$/.test(pincode)) {
    throw new MerchantApiError(MERCHANT_ERROR_CODES.VALIDATION_ERROR, "Enter a 6-digit PIN code.", [
      { field: "pincode", message: "Must be 6 digits and cannot start with 0." },
    ]);
  }
  const result = await lookupPincodeWithAvailability(pincode);
  if (!result.offices.length && !result.answered) {
    throw new MerchantApiError(
      MERCHANT_ERROR_CODES.UPSTREAM_SERVICE_UNAVAILABLE,
      "The PIN code directory is not responding. Try again shortly."
    );
  }
  return {
    pincode,
    found: result.offices.length > 0,
    city: result.offices[0]?.city ?? null,
    state: result.offices[0]?.state ?? null,
    offices: result.offices,
  };
}
