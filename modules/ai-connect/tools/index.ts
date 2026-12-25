import type { AiTool } from "@/modules/ai-connect/tools/define";
import { exportReportTool } from "@/modules/ai-connect/tools/export";
import { listInvoicesTool, listLabelsTool, listManifestsTool } from "@/modules/ai-connect/tools/files";
import { getOrderTool, getTotalsTool, listFailedBookingsTool, listOrdersTool } from "@/modules/ai-connect/tools/orders";
import { listDeliveryProblemsTool, trackParcelTool } from "@/modules/ai-connect/tools/parcels";
import { lookupPincodeTool } from "@/modules/ai-connect/tools/places";
import { getShippingRateTool } from "@/modules/ai-connect/tools/rates";
import { getRevenueTool } from "@/modules/ai-connect/tools/revenue";

export const AI_TOOLS: readonly AiTool[] = [
  listOrdersTool,
  getOrderTool,
  listFailedBookingsTool,
  trackParcelTool,
  listDeliveryProblemsTool,
  getTotalsTool,
  getRevenueTool,
  listLabelsTool,
  listManifestsTool,
  listInvoicesTool,
  exportReportTool,
  getShippingRateTool,
  lookupPincodeTool,
];
