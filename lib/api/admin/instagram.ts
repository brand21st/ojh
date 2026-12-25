import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import type { AdminContext } from "@/lib/api/admin-context";
import { logError } from "@/lib/logger";

/** Sorted by name. A workspace not in the list gets the amount for everyone. */
export type FreeReplies = { everyone: number; workspaces: Array<{ organizationId: string; name: string; monthlyReplies: number }> };

/** Both fields must be there: a request without a workspace must not change the amount for everyone. */
const changeSchema = z
  .object({
    /** Null means everyone. */
    organizationId: z.uuid().nullable(),
    /** Null takes a workspace's own amount away. */
    monthlyReplies: z.number().int("Enter a whole number.").min(0, "Enter 0 or more.").max(10_000, "Enter 10,000 or less.").nullable(),
  })
  .refine(({ organizationId, monthlyReplies }) => organizationId !== null || monthlyReplies !== null, "Enter an amount for everyone.");

function failed(action: string, error: { code?: string; message: string }): never {
  logError("instagram.admin_failed", { action, code: error.code, message: error.message });
  throw new AppError(ERROR_CODES.JOB_FAILED, "The free replies could not be read or saved. Try again.");
}

async function loadFreeReplies(supabase: SupabaseClient): Promise<FreeReplies> {
  const table = () => supabase.from("instagram_free_replies").select("organization_id, monthly_replies");
  // Read on its own: a long list is cut off at the row limit, and this row could be the one left out.
  const [everyone, workspaces] = await Promise.all([
    table().is("organization_id", null).maybeSingle(),
    // Leaves out the row without a workspace.
    table().gte("organization_id", "00000000-0000-0000-0000-000000000000").order("organization_id"),
  ]);
  if (everyone.error) failed("read", everyone.error);
  if (workspaces.error) failed("read", workspaces.error);
  const own = workspaces.data ?? [];
  const names = new Map<string, string>();
  if (own.length) {
    const found = await supabase.from("organizations").select("id, name").in("id", own.map((row) => row.organization_id));
    if (found.error) failed("read names", found.error);
    for (const row of found.data ?? []) names.set(String(row.id), String(row.name));
  }
  return {
    everyone: Number(everyone.data?.monthly_replies ?? 0),
    workspaces: own
      .map((row) => ({
        organizationId: String(row.organization_id),
        name: names.get(String(row.organization_id)) ?? "Unnamed workspace",
        monthlyReplies: Number(row.monthly_replies),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Free AI replies a month. The caller has already checked that this is a platform admin. */
export async function handleAdminInstagram(request: NextRequest, supabase: SupabaseClient, ctx: AdminContext, slugs: string[], method: string) {
  const key = `${method} ${slugs.join("/")}`;
  if (key === "GET free-replies") return loadFreeReplies(supabase);
  if (key === "PATCH free-replies") {
    const { organizationId, monthlyReplies } = changeSchema.parse(await request.json());
    const { data: found, error } = await supabase.rpc("instagram_set_free_replies", {
      p_org: organizationId,
      p_replies: monthlyReplies,
      p_actor: ctx.userId,
      p_ip: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    });
    if (error) failed("save", error);
    if (!found) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Workspace not found.");
    return loadFreeReplies(supabase);
  }
  throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, "Not found.");
}
