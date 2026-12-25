import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import type { TenantContext } from "@/lib/api/context";

export type AiToolContext = { db: SupabaseClient; tenant: TenantContext; connectionId: string };

/**
 * One question an AI app may ask. Every tool is view-only, and reads only `ctx.tenant`'s workspace:
 * the service-role client skips row security, so a query without that filter would cross sellers.
 */
export type AiTool<S extends z.ZodObject = z.ZodObject> = {
  name: string;
  title: string;
  description: string;
  input: S;
  /** Dashboard route whose permission and plan rules apply; null when any member may use it. */
  gate: { method: string; path: string; area: string } | null;
  /** Set when the answer comes from India Post or another outside service. */
  openWorld?: boolean;
  run(ctx: AiToolContext, args: z.infer<S>): Promise<Record<string, unknown>>;
};

export function defineAiTool<S extends z.ZodObject>(tool: AiTool<S>): AiTool<S> {
  return tool;
}
