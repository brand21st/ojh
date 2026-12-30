import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { MAX_LABELS } from "@/modules/labels/multi-up/request";
import { parseLabelTemplate, type LabelTemplate } from "@/modules/labels/template-schema";

export const DEFAULT_MULTI_PRINT_QUANTITY = 2;

export function parseMultiPrintDefaultQuantity(value: unknown): number {
  const quantity = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LABELS) {
    return DEFAULT_MULTI_PRINT_QUANTITY;
  }
  return quantity;
}

export function requireMultiPrintDefaultQuantity(value: unknown): number {
  const quantity = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LABELS) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `Choose between 1 and ${MAX_LABELS} labels on a page.`
    );
  }
  return quantity;
}

function isMissingQuantityColumn(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  const text = `${error.code ?? ""} ${error.message ?? ""}`;
  return error.code === "PGRST204" || error.code === "42703" || /multi_print_default_quantity|schema cache/i.test(text);
}

export async function getLabelTemplateRow(
  supabase: SupabaseClient,
  organizationId: string
): Promise<{ template: LabelTemplate; multiPrintDefaultQuantity: number }> {
  const withQuantity = await supabase
    .from("label_templates")
    .select("template, multi_print_default_quantity")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (!withQuantity.error) {
    return {
      template: parseLabelTemplate(withQuantity.data?.template),
      multiPrintDefaultQuantity: parseMultiPrintDefaultQuantity(withQuantity.data?.multi_print_default_quantity),
    };
  }
  if (!isMissingQuantityColumn(withQuantity.error)) throw withQuantity.error;

  const { data, error } = await supabase
    .from("label_templates")
    .select("template")
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) throw error;
  return {
    template: parseLabelTemplate(data?.template),
    multiPrintDefaultQuantity: DEFAULT_MULTI_PRINT_QUANTITY,
  };
}

export async function getLabelTemplate(supabase: SupabaseClient, organizationId: string): Promise<LabelTemplate> {
  const row = await getLabelTemplateRow(supabase, organizationId);
  return row.template;
}

export async function saveLabelTemplate(
  supabase: SupabaseClient,
  organizationId: string,
  template: LabelTemplate
) {
  const parsed = parseLabelTemplate(template);
  const { error } = await supabase.from("label_templates").upsert({
    organization_id: organizationId,
    template: parsed,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
  return parsed;
}

export async function saveMultiPrintDefaultQuantity(
  supabase: SupabaseClient,
  organizationId: string,
  quantity: number
) {
  const parsed = requireMultiPrintDefaultQuantity(quantity);
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("label_templates")
    .update({
      multi_print_default_quantity: parsed,
      updated_at: now,
    })
    .eq("organization_id", organizationId)
    .select("multi_print_default_quantity")
    .maybeSingle();
  if (error) {
    if (isMissingQuantityColumn(error)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Apply the Multi print quantity default migration, then save again."
      );
    }
    throw error;
  }
  if (data) return parseMultiPrintDefaultQuantity(data.multi_print_default_quantity);

  const { data: created, error: insertError } = await supabase
    .from("label_templates")
    .insert({
      organization_id: organizationId,
      template: parseLabelTemplate(undefined),
      multi_print_default_quantity: parsed,
      updated_at: now,
    })
    .select("multi_print_default_quantity")
    .single();
  if (insertError) throw insertError;
  return parseMultiPrintDefaultQuantity(created?.multi_print_default_quantity);
}
