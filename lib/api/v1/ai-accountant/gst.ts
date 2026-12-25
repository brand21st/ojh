import { jsonBody, type AccountantRoute } from "@/lib/api/v1/ai-accountant/shared";
import { listGstDrafts, prepareGstReturn } from "@/modules/ai-accountant/gst-service";

/** GSTR-1 and GSTR-3B drafts. */
export async function handleGstRoutes({ request, admin, ctx, key }: AccountantRoute) {
  const org = ctx.organizationId;
  if (key === "GET ai-accountant/gst/drafts") return listGstDrafts(admin, org);
  if (key === "POST ai-accountant/gst/drafts") return prepareGstReturn(admin, org, await jsonBody(request));
  return null;
}
