import { apiRouteWithContext } from "@/lib/api/handler";
import { requireAdminAccess } from "@/lib/api/admin-context";
import { handleAdminRoutes } from "@/lib/api/admin/handle";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { ADMIN_ROLE_LABEL, salesMarketingCanCall } from "@/lib/admin/staff-access";
import { adminFeatures } from "@/lib/admin/features";

const dispatch = apiRouteWithContext<{ slug: string[] }>(async (request, context) => {
  const { slug } = await context.params;
  const path = slug ?? [];
  const ctx = await requireAdminAccess();
  if (path[0] === "session" && path.length === 1 && request.method === "GET") {
    return { role: ctx.role, roleLabel: ADMIN_ROLE_LABEL[ctx.role], userId: ctx.userId, email: ctx.email, features: adminFeatures() };
  }
  if (ctx.role !== "super" && !salesMarketingCanCall(path, request.method)) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Super Admin access required.");
  }
  return handleAdminRoutes(request, ctx, path, request.method);
});

export const GET = dispatch;
export const POST = dispatch;
export const PATCH = dispatch;
export const PUT = dispatch;
export const DELETE = dispatch;
