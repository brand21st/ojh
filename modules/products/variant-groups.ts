import type { SupabaseClient } from "@supabase/supabase-js";
import type { TenantContext } from "@/lib/api/context";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { logError, logWarn } from "@/lib/logger";
import { roundMoney } from "@/modules/orders/payment";
import { mapProduct, PRODUCT_SELECT } from "@/modules/products/service";
import type { ProductOption, VariantGroupInput, VariantGroupRecord } from "@/modules/products/variant-options";

type DbError = { code?: string; message?: string };

const GROUP_NOT_FOUND = "This group of variants was not found. Refresh the page and try again.";
const SAVE_FAILED = "Could not save these variants. Try again.";
const UNGROUP_FAILED = "Could not ungroup these variants. Try again.";
const NOT_ALLOWED = "You do not have permission to change products.";

function readError(ctx: TenantContext, error: DbError): never {
  logError("products.variants.read_failed", { organizationId: ctx.organizationId, code: error.code, message: error.message });
  throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Could not load these variants. Try again.");
}

function writeError(ctx: TenantContext, error: DbError, failed: string): never {
  const message = error.message ?? "";
  if (error.code === "42501") throw new AppError(ERROR_CODES.FORBIDDEN, NOT_ALLOWED);
  // save_product_group raises P0001 and P0002 itself, always with text written for the merchant.
  if (error.code === "P0002" && message) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, message);
  if (error.code === "P0001" && message) throw new AppError(ERROR_CODES.VALIDATION_ERROR, message);
  if (error.code === "23505") {
    throw new AppError(
      ERROR_CODES.CONFLICT,
      /^The SKU [\s\S]+ is already used by another product\.$/.test(message)
        ? message
        : "These variants were changed by someone else. Refresh the page and try again."
    );
  }
  logError("products.variants.write_failed", { organizationId: ctx.organizationId, code: error.code, message });
  throw new AppError(ERROR_CODES.VALIDATION_ERROR, failed);
}

export async function getVariantGroup(supabase: SupabaseClient, ctx: TenantContext, groupId: string): Promise<VariantGroupRecord> {
  const [group, products] = await Promise.all([
    supabase
      .from("product_groups")
      .select("id, name, options")
      .eq("organization_id", ctx.organizationId)
      .eq("id", groupId)
      .maybeSingle(),
    supabase
      .from("products")
      .select(PRODUCT_SELECT)
      .eq("organization_id", ctx.organizationId)
      .eq("group_id", groupId)
      .order("variant_position")
      .order("id"),
  ]);
  const error = group.error ?? products.error;
  if (error) readError(ctx, error);
  if (!group.data) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, GROUP_NOT_FOUND);
  return {
    id: String(group.data.id),
    name: String(group.data.name),
    options: group.data.options as ProductOption[],
    variants: ((products.data ?? []) as Record<string, unknown>[]).map((row) => {
      const product = mapProduct(row);
      return {
        productId: String(product.id),
        name: String(product.name),
        values: product.optionValues,
        sku: String(product.sku),
        price: product.price,
        compareAtPrice: product.compareAtPrice,
        stock: product.onHand,
      };
    }),
  };
}

/** Creates the group when `groupId` is null. Variants left out of an existing group stay in Inventory, ungrouped. */
export async function saveVariantGroup(
  supabase: SupabaseClient,
  ctx: TenantContext,
  groupId: string | null,
  input: VariantGroupInput
) {
  const { data, error } = await supabase.rpc("save_product_group", {
    p_organization_id: ctx.organizationId,
    p_group_id: groupId,
    p_base_product_id: input.baseProductId,
    p_name: input.name,
    p_options: input.options,
    p_members: input.variants.map((variant) => ({
      ...variant,
      price: roundMoney(variant.price),
      compareAtPrice: variant.compareAtPrice == null ? null : roundMoney(variant.compareAtPrice),
    })),
    p_expected: input.expected,
  });
  if (error) writeError(ctx, error, SAVE_FAILED);
  let group: VariantGroupRecord;
  try {
    group = await getVariantGroup(supabase, ctx, String(data));
  } catch {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "These variants were saved, but could not be loaded again. Refresh the page.",
      { saved: true }
    );
  }
  const known = new Set(input.variants.map((variant) => variant.productId));
  const created = group.variants.map((variant) => variant.productId).filter((id) => !known.has(id));
  if (created.length) await copyAccountingDetails(supabase, ctx, input.baseProductId, created);
  return group;
}

/**
 * Gives new variants the tax rate and cost of the product they were copied from. Never fails the save: these
 * tables belong to the accounting add-on, and only an owner or admin may write them.
 */
async function copyAccountingDetails(supabase: SupabaseClient, ctx: TenantContext, baseProductId: string, created: string[]) {
  const copy = async (table: string, columns: string) => {
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .eq("organization_id", ctx.organizationId)
      .eq("product_id", baseProductId)
      .order("effective_from", { ascending: false })
      .limit(20);
    const names = columns.split(", ");
    const rows = created.flatMap((productId) =>
      ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
        organization_id: ctx.organizationId,
        product_id: productId,
        ...Object.fromEntries(names.map((name) => [name, row[name]])),
      }))
    );
    const failed = error ?? (rows.length ? (await supabase.from(table).insert(rows)).error : null);
    if (failed) logWarn("products.variants.copy_failed", { organizationId: ctx.organizationId, table, code: failed.code, message: failed.message });
  };
  await Promise.all([
    copy("product_tax_profiles", "hsn_sac, rate_bps, cess_bps, effective_from, created_at"),
    copy("product_costs", "unit_cost, effective_from, created_at"),
  ]);
}

/** Deletes the group only. The foreign key clears group_id on its products and keeps them. */
export async function ungroupVariants(supabase: SupabaseClient, ctx: TenantContext, groupId: string) {
  const group = await supabase
    .from("product_groups")
    .select("id")
    .eq("organization_id", ctx.organizationId)
    .eq("id", groupId)
    .maybeSingle();
  if (group.error) writeError(ctx, group.error, UNGROUP_FAILED);
  if (!group.data) throw new AppError(ERROR_CODES.RESOURCE_NOT_FOUND, GROUP_NOT_FOUND);
  const { data, error } = await supabase
    .from("product_groups")
    .delete()
    .eq("organization_id", ctx.organizationId)
    .eq("id", groupId)
    .select("id")
    .maybeSingle();
  if (error) writeError(ctx, error, UNGROUP_FAILED);
  // Row security hides the row from a delete it does not allow, instead of failing.
  if (!data) throw new AppError(ERROR_CODES.FORBIDDEN, NOT_ALLOWED);
  return { id: groupId };
}
