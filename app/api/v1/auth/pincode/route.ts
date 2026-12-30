import { NextRequest } from "next/server";
import { requireTenant } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { apiRoute } from "@/lib/api/handler";
import {
  lookupIndiaPostPincodeDirectory,
  type DirectoryOfficeSearch,
} from "@/lib/india-post/pincode-directory";
import { rateLimit } from "@/lib/security/rate-limit";
import { createServerSupabase } from "@/lib/supabase/server";
import { ensurePersistedIndiaPostSession } from "@/modules/india-post/session";

async function optionalIndiaPostPincodeSearch(): Promise<DirectoryOfficeSearch | undefined> {
  try {
    const ctx = await requireTenant();
    const supabase = await createServerSupabase();
    const { data } = await supabase
      .from("india_post_connections")
      .select("*")
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();
    if (!data?.encrypted_username || !data?.encrypted_password) return undefined;
    return async (pincode) => {
      const provider = await ensurePersistedIndiaPostSession(supabase, data);
      return provider.searchPostOffices(pincode);
    };
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.code === ERROR_CODES.AUTH_REQUIRED ||
        error.code === ERROR_CODES.TENANT_ACCESS_DENIED ||
        error.code === ERROR_CODES.FORBIDDEN ||
        error.code === ERROR_CODES.AUTH_UNAVAILABLE ||
        error.code === ERROR_CODES.PROFILE_UNAVAILABLE)
    ) {
      return undefined;
    }
    return undefined;
  }
}

export const GET = apiRoute(async (request: NextRequest) => {
  const ip = request.headers.get("x-forwarded-for") ?? "local";
  const limited = rateLimit(`${ip}:auth/pincode`, 30, 60_000);
  if (!limited.ok) {
    throw new AppError(ERROR_CODES.RATE_LIMITED, "Too many requests. Try again shortly.");
  }

  const pincode = request.nextUrl.searchParams.get("pincode") ?? "";
  const digits = pincode.replace(/\D/g, "").slice(0, 6);
  if (!/^[1-9][0-9]{5}$/.test(digits)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Enter a valid 6-digit PIN code.");
  }

  const searchPostOffices = await optionalIndiaPostPincodeSearch();
  return lookupIndiaPostPincodeDirectory(digits, { searchPostOffices });
});
