import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { TenantContext } from "@/lib/api/context";
import { defineTool, type AgentToolDef } from "@/modules/agent-core/tools";

/**
 * The dashboard page the merchant had open when they asked. Sent by the browser, so untrusted:
 * only a bare pathname (letters, digits, _ - [ ] segments) and an id-shaped entityId pass, so no
 * free text reaches the model. The client must send `usePathname()` without query or fragment.
 */
export const pageContextSchema = z.object({
  path: z
    .string()
    .max(200)
    .regex(/^\/dashboard(\/[A-Za-z0-9_\-\[\]]+)*$/, "path must be a dashboard page, without query or fragment"),
  entityType: z.enum(["order", "shipment", "manifest"]).optional(),
  entityId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,100}$/, "entityId must be an id")
    .optional(),
});

export type PageContext = z.infer<typeof pageContextSchema>;

export type SidekickCtx = {
  /** User-scoped request client: every merchant-data read goes through existing services with this. */
  supabase: SupabaseClient;
  /**
   * Service role. Used only for sidekick_* table writes (pending actions) and the sanctioned
   * wallet reads the dashboard itself does with service role (wallet overview, recharge limits).
   * Always scoped to tenant.organizationId; never for merchant-data writes.
   */
  admin: SupabaseClient;
  tenant: TenantContext;
  threadId: string;
  page: PageContext;
};

/** defineTool with the Sidekick context fixed, so each tool's schema type is inferred. */
export function sidekickTool<S extends z.ZodTypeAny>(def: AgentToolDef<S, SidekickCtx>) {
  return defineTool<S, SidekickCtx>(def);
}
