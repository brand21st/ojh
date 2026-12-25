import { jsonBody, type AccountantRoute } from "@/lib/api/v1/ai-accountant/shared";
import { listSoldItems, saveItems } from "@/modules/ai-accountant/items";
import { istDate } from "@/modules/ai-accountant/period";

/** What sold products cost, their GST rate and HSN. */
export async function handleItemRoutes({ request, admin, ctx, key }: AccountantRoute) {
  if (key === "GET ai-accountant/items") return listSoldItems(admin, ctx.organizationId, istDate());
  if (key === "POST ai-accountant/items") return saveItems(admin, ctx.organizationId, await jsonBody(request), ctx.userId);
  return null;
}
