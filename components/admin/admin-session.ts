"use client";

import { useQuery } from "@tanstack/react-query";
import { api, isConfirmedSessionLoss, isTransientApiAuthError } from "@/lib/hooks/use-api";
import type { AdminFeatures } from "@/lib/admin/features";
import type { AdminRole } from "@/lib/admin/staff-access";

export type AdminSession = {
  role: AdminRole;
  roleLabel: string;
  userId: string;
  email: string | null;
  features?: AdminFeatures;
};

/** Who is using the admin area. Shared by the shell, sidebar and pages (one request, cached). */
export function useAdminSession() {
  return useQuery({
    queryKey: ["admin", "session"],
    queryFn: () => api<AdminSession>("/api/admin/session"),
    staleTime: 5 * 60_000,
    retry: (failureCount, error) => {
      if (isConfirmedSessionLoss(error)) return false;
      if (isTransientApiAuthError(error)) return failureCount < 2;
      return false;
    },
    retryDelay: (failureCount) => Math.min(1000 * 2 ** failureCount, 4000),
  });
}

export function useIsSuperAdmin() {
  return useAdminSession().data?.role === "super";
}
