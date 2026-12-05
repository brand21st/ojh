import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { siteConfig } from "@/lib/site-config";
import { getLiveSubscription } from "@/modules/billing/subscriptions";
import { loadOnboarding } from "@/modules/onboarding/service";
import { progressPercent, type EvaluatedStep } from "@/modules/onboarding/steps";

export type SupportSummaryInput = {
  orgId: string;
  orgName: string;
  subscriptionStatus: string | null;
  steps: EvaluatedStep[];
  progress: number;
  indiaPostEnv: string | null;
  contractId: string | null;
  customerId: string | null;
  /** Accepted so callers can pass the row as-is; deliberately never rendered. */
  lastError?: string | null;
};

export type SupportSummary = { text: string; fields: Record<string, string>; whatsappUrl: string };

export function maskId(value: string | null | undefined): string {
  const v = (value ?? "").trim();
  if (!v) return "—";
  if (v.length <= 4) return "••••";
  return `••••${v.slice(-4)}`;
}

export function supportWhatsappUrl(number: string, text: string) {
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}

/**
 * Text a merchant can paste or send to PostBus support. Contains statuses and reason codes only:
 * no credentials, tokens, provider error text, phone numbers, or full contract / customer ids.
 */
export function buildSupportSummary(input: SupportSummaryInput): Omit<SupportSummary, "whatsappUrl"> {
  const fields: Record<string, string> = {
    workspace: input.orgId.slice(0, 8),
    workspace_name: input.orgName.slice(0, 80),
    plan_status: input.subscriptionStatus ?? "none",
    progress: `${input.progress}%`,
    india_post_env: input.indiaPostEnv ?? "—",
    customer_id: maskId(input.customerId),
    contract_id: maskId(input.contractId),
  };
  const stepLines = input.steps.map(
    (step) => `- ${step.key}: ${step.status}${step.reason ? ` (${step.reason})` : ""}`
  );
  const text = [
    "PostBus onboarding help request",
    `Workspace: ${fields.workspace_name} [${fields.workspace}]`,
    `Plan: ${fields.plan_status} · Progress: ${fields.progress}`,
    `India Post: ${fields.india_post_env} · Customer ID ${fields.customer_id} · Contract ${fields.contract_id}`,
    "Steps:",
    ...stepLines,
  ].join("\n");
  return { text, fields };
}

export async function loadSupportSummary(admin: SupabaseClient, ctx: TenantContext): Promise<SupportSummary> {
  const org = ctx.organizationId;
  const [loaded, connection, subscription] = await Promise.all([
    loadOnboarding(admin, org),
    admin
      .from("india_post_connections")
      .select("environment, bulk_customer_id, contract_id")
      .eq("organization_id", org)
      .maybeSingle(),
    getLiveSubscription(admin, org).catch(() => null),
  ]);
  const c = (connection.data ?? null) as { environment?: string; bulk_customer_id?: string; contract_id?: string } | null;
  const summary = buildSupportSummary({
    orgId: org,
    orgName: ctx.organizationName,
    subscriptionStatus: subscription?.status ?? null,
    steps: loaded.steps,
    progress: progressPercent(loaded.steps),
    indiaPostEnv: c?.environment ?? null,
    contractId: c?.contract_id ?? null,
    customerId: c?.bulk_customer_id ?? null,
  });
  return { ...summary, whatsappUrl: supportWhatsappUrl(siteConfig.supportWhatsapp, summary.text) };
}
