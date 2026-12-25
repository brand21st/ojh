import { defineAiTool } from "@/modules/ai-connect/tools/define";
import { consumeMerchantRate } from "@/modules/merchant-api/rate-limit";
import { quoteMerchantRate } from "@/modules/merchant-api/rates";
import { merchantRateSchema } from "@/modules/merchant-api/schema";

const QUOTES_PER_WORKSPACE = 20;

export const getShippingRateTool = defineAiTool({
  name: "get_shipping_rate",
  title: "Get an India Post rate",
  description:
    "An India Post price estimate in rupees from the seller's own pickup PIN code. SP_INLAND_PARCEL is Speed Post parcel, SP_INLAND_DOC is Speed Post document. Ask for the parcel's weight and size if they are not known.",
  input: merchantRateSchema.pick({
    destination_pincode: true,
    service: true,
    weight_grams: true,
    length_cm: true,
    width_cm: true,
    height_cm: true,
    cod_amount: true,
  }),
  gate: { method: "POST", path: "india-post/tariff-quotes", area: "shipping rates" },
  openWorld: true,
  run: async ({ db, tenant }, args) => {
    await consumeMerchantRate(db, `ai:rates:${tenant.organizationId}`, QUOTES_PER_WORKSPACE, 60_000);
    return quoteMerchantRate(
      db,
      {
        apiKeyId: null,
        mode: "live",
        organizationId: tenant.organizationId,
        organizationName: tenant.organizationName,
        accountStatus: "ACTIVE",
        scopes: ["rates:read"],
        keyPrefix: "",
        createdBy: tenant.userId,
      },
      args
    );
  },
});
