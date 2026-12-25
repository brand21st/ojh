import type { AiTool } from "@/modules/ai-connect/tools/define";
import { getOrderTool, getTotalsTool, listFailedBookingsTool, listOrdersTool } from "@/modules/ai-connect/tools/orders";
import { listDeliveryProblemsTool, trackParcelTool } from "@/modules/ai-connect/tools/parcels";
import { lookupPincodeTool } from "@/modules/ai-connect/tools/places";
import { getShippingRateTool } from "@/modules/ai-connect/tools/rates";

export const AI_TOOLS: readonly AiTool[] = [
  listOrdersTool,
  getOrderTool,
  listFailedBookingsTool,
  trackParcelTool,
  listDeliveryProblemsTool,
  getTotalsTool,
  getShippingRateTool,
  lookupPincodeTool,
];
