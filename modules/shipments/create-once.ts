import type { SupabaseClient } from "@supabase/supabase-js";

export function databaseFunctionMissing(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  return (
    error.code === "PGRST202" || error.code === "42883" || /could not find the function/i.test(error.message ?? "")
  );
}

/**
 * Inserts the order's shipment, or returns the one another request created meanwhile
 * (`created: false`). Shopify sends several webhooks for a new order at once, so reading first and
 * inserting later is not enough.
 */
export async function insertOrderShipmentOnce(
  supabase: SupabaseClient,
  row: { organization_id: string; order_id: string } & Record<string, unknown>
): Promise<{ created: boolean; shipment: { id: string } & Record<string, unknown> }> {
  const { data, error } = await supabase.rpc("create_order_shipment_once", {
    p_organization_id: row.organization_id,
    p_order_id: row.order_id,
    p_shipment: row,
  });
  const result = data as { created?: boolean; shipment?: { id: string } & Record<string, unknown> } | null;
  if (!error && result?.shipment?.id) return { created: result.created === true, shipment: result.shipment };
  if (error && !databaseFunctionMissing(error)) throw new Error(error.message);

  // The migration is not applied yet: behave as before it.
  const { data: inserted, error: insertError } = await supabase.from("shipments").insert(row).select().single();
  if (insertError || !inserted) throw new Error(insertError?.message || "Shipment create failed.");
  return { created: true, shipment: inserted };
}
