import { z } from "zod";
import { defineAiTool } from "@/modules/ai-connect/tools/define";
import { lookupMerchantPincode } from "@/modules/merchant-api/rates";

export const lookupPincodeTool = defineAiTool({
  name: "lookup_pincode",
  title: "Look up a PIN code",
  description: "City, state and post offices for a 6-digit Indian PIN code.",
  input: z.object({ pincode: z.string().describe("6-digit PIN code, for example 682001") }),
  gate: null,
  openWorld: true,
  run: (_ctx, { pincode }) => lookupMerchantPincode(pincode.trim()),
});
