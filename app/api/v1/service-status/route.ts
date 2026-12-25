import { requireTenant } from "@/lib/api/context";
import { apiRoute } from "@/lib/api/handler";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadIndiaPostNotice } from "@/modules/india-post/service-health";
import type { ServiceStatusResponse } from "@/types/service-status";

export const GET = apiRoute(async (): Promise<ServiceStatusResponse> => {
  await requireTenant();
  return { indiaPost: await loadIndiaPostNotice(await createServerSupabase()) };
});
