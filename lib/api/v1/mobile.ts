import type { NextRequest } from "next/server";
import { z } from "zod";
import type { TenantContext } from "@/lib/api/context";
import { createAdminClient } from "@/lib/supabase/admin";
import { sessionIdFromHeaders } from "@/lib/supabase/app-token";
import { registerDevice, removeDevice } from "@/modules/mobile/devices";
import { registerDeviceSchema } from "@/modules/mobile/schema";

export async function handleMobileRoutes(
  request: NextRequest,
  ctx: TenantContext,
  method: string,
  slugs: string[]
) {
  if (slugs[0] !== "mobile" || slugs[1] !== "devices") return null;
  if (method === "PUT" && slugs.length === 2) {
    const body = registerDeviceSchema.parse(await request.json().catch(() => ({})));
    return registerDevice(createAdminClient(), ctx, body, sessionIdFromHeaders(request.headers));
  }
  if (method === "DELETE" && slugs.length === 3) {
    return removeDevice(createAdminClient(), ctx, z.uuid().parse(slugs[2]));
  }
  return null;
}
