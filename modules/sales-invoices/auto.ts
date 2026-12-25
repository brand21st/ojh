import type { SupabaseClient } from "@supabase/supabase-js";
import { createBackgroundJob } from "@/modules/jobs/service";
import { getSalesInvoiceSettings } from "@/modules/sales-invoices/service";

export async function maybeEnqueueSalesInvoice(
  supabase: SupabaseClient,
  input: { organizationId: string; orderId: string; event: "ORDER_CREATED" | "PAYMENT_CONFIRMED"; userId?: string }
) {
  const settings = await getSalesInvoiceSettings(supabase, input.organizationId);
  if (!settings.autoIssue || settings.autoIssueEvent !== input.event) return;
  await createBackgroundJob(supabase, {
    organizationId: input.organizationId,
    jobType: "sales-invoice-issue",
    entityType: "order",
    entityId: input.orderId,
    userId: input.userId,
  });
}

/** Returns null when there is nothing to invoice: the order was cancelled or deleted after the job was queued. */
export async function runAutoSalesInvoice(supabase: SupabaseClient, organizationId: string, orderId: string, userId?: string) {
  const { data: order, error } = await supabase
    .from("orders")
    .select("status")
    .eq("organization_id", organizationId)
    .eq("id", orderId)
    .maybeSingle();
  if (error) {
    throw Object.assign(new Error(`Could not read the order: ${error.message}`), { code: "TEMPORARY_PROVIDER_FAILURE" });
  }
  // Invoice numbers are sequential and cannot be taken back, so check before a draft is created.
  if (!order || order.status === "CANCELLED") return null;

  const { createSalesInvoiceFromOrder, issueSalesInvoice } = await import("@/modules/sales-invoices/service");
  const invoice = await createSalesInvoiceFromOrder(supabase, organizationId, orderId, userId);
  if (invoice.status === "ISSUED" || invoice.status === "CANCELLED") return invoice;
  return issueSalesInvoice(supabase, organizationId, invoice.id, userId);
}
