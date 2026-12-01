import { matchesPlatformAdminEmail } from "@/lib/admin/access";
import type { AdminRole } from "@/lib/admin/staff-access";
import { isTransientAuthClass } from "@/lib/auth/session/classify";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { env } from "@/lib/env";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { getRequestAuthUser } from "@/lib/supabase/request-auth";

export type AdminContext = {
  userId: string;
  email: string | null;
  /** Set by requireAdminAccess; absent means the caller came through requirePlatformAdmin (super). */
  role?: AdminRole;
};

export async function requirePlatformAdmin(): Promise<AdminContext> {
  const { supabase, user, classification } = await getRequestAuthUser();
  if (classification && isTransientAuthClass(classification)) {
    throw new AppError(ERROR_CODES.AUTH_UNAVAILABLE, "Authentication is temporarily unavailable. Try again shortly.");
  }
  if (!user) {
    throw new AppError(ERROR_CODES.AUTH_REQUIRED, "Please sign in to continue.");
  }

  const email = (user.email ?? "").trim().toLowerCase();
  const { data: existing } = await supabase
    .from("platform_admins")
    .select("id, user_id, email")
    .or(`user_id.eq.${user.id}${email ? `,email.eq.${email}` : ""}`)
    .maybeSingle();

  if (!existing) {
    if (!matchesPlatformAdminEmail(email, env.platformAdminEmail) || !hasAdminClient()) {
      throw new AppError(ERROR_CODES.FORBIDDEN, "Super Admin access required.");
    }
    await createAdminClient().from("platform_admins").upsert(
      { user_id: user.id, email },
      { onConflict: "email" }
    );
  } else if (!existing.user_id && hasAdminClient()) {
    await createAdminClient().from("platform_admins").update({ user_id: user.id }).eq("id", existing.id);
  }

  return { userId: user.id, email: user.email ?? null };
}

export type AdminAccessContext = AdminContext & { role: AdminRole };

/**
 * Super admins get role "super". Otherwise a row in admin_staff (service-role lookup) grants the
 * limited Sales & Marketing role. Callers must still check salesMarketingCanCall for that role.
 */
export async function requireAdminAccess(): Promise<AdminAccessContext> {
  try {
    return { ...(await requirePlatformAdmin()), role: "super" };
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== ERROR_CODES.FORBIDDEN) throw error;
  }
  const { user } = await getRequestAuthUser();
  if (!user || !hasAdminClient()) throw new AppError(ERROR_CODES.FORBIDDEN, "Super Admin access required.");
  const { data: staff } = await createAdminClient()
    .from("admin_staff")
    .select("role")
    .eq("user_id", user.id)
    .maybeSingle();
  if (staff?.role !== "sales_marketing") {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Super Admin access required.");
  }
  return { userId: user.id, email: user.email ?? null, role: "sales_marketing" };
}
