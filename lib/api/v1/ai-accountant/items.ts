import { jsonBody, type AccountantRoute } from "@/lib/api/v1/ai-accountant/shared";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { listSoldItems, saveItems } from "@/modules/ai-accountant/items";
import { istDate } from "@/modules/ai-accountant/period";

/**
 * Edits can wait in a browser tab while another tab changes the workspace. The request may say which
 * workspace they belong to. It is only compared: the workspace always comes from the signed-in member.
 */
function assertSameWorkspace(body: unknown, organizationId: string) {
  const expected = (body as { expectedOrganizationId?: unknown } | null)?.expectedOrganizationId;
  if (expected !== undefined && expected !== organizationId) {
    throw new AppError(ERROR_CODES.CONFLICT, "You are signed in to a different workspace now. Nothing was saved.");
  }
}

/** What sold products cost, their GST rate and HSN. */
export async function handleItemRoutes({ request, admin, ctx, key }: AccountantRoute) {
  const org = ctx.organizationId;
  if (key === "GET ai-accountant/items") return { organizationId: org, ...(await listSoldItems(admin, org, istDate())) };
  if (key === "POST ai-accountant/items") {
    const body = await jsonBody(request);
    assertSameWorkspace(body, org);
    return saveItems(admin, org, body, ctx.userId);
  }
  return null;
}
