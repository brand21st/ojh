import { jsonBody, type AccountantRoute } from "@/lib/api/v1/ai-accountant/shared";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { writeAccountingAudit } from "@/modules/ai-accountant/audit";
import { loadBooksContext } from "@/modules/ai-accountant/books-context";
import { listGstDrafts, prepareGstReturn } from "@/modules/ai-accountant/gst-service";
import { queueLedgerUpdate } from "@/modules/ai-accountant/ledger/update-job";

/** GSTR-1 and GSTR-3B drafts, and the current GST rates for past orders. */
export async function handleGstRoutes({ request, admin, ctx, key }: AccountantRoute) {
  const org = ctx.organizationId;
  if (key === "GET ai-accountant/gst/drafts") return listGstDrafts(admin, org);
  if (key === "POST ai-accountant/gst/drafts") return prepareGstReturn(admin, org, await jsonBody(request));
  if (key === "POST ai-accountant/gst/apply-rates") {
    if (!(await loadBooksContext(admin, org)).gstRegistered) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Add your GSTIN in AI Accountant settings first.");
    }
    const result = await queueLedgerUpdate(admin, org, { userId: ctx.userId, retax: true });
    await writeAccountingAudit(admin, { organizationId: org, actorId: ctx.userId, action: "gst.rates_applied_to_past_orders" });
    return result;
  }
  return null;
}
