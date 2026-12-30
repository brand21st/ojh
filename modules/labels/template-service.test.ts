import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "@/lib/api/errors";
import {
  getLabelTemplateRow,
  saveMultiPrintDefaultQuantity,
} from "@/modules/labels/template-service";
import { indiaPostLabelTemplate } from "@/modules/labels/template-schema";

function client(handlers: {
  select?: () => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
  update?: () => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
}) {
  const api = {
    select() {
      return api;
    },
    eq() {
      return api;
    },
    maybeSingle: () => handlers.select?.() ?? Promise.resolve({ data: null, error: null }),
    single: () => handlers.select?.() ?? Promise.resolve({ data: null, error: null }),
    update() {
      return {
        eq() {
          return {
            select() {
              return {
                maybeSingle: () =>
                  handlers.update?.() ?? Promise.resolve({ data: null, error: null }),
              };
            },
          };
        },
      };
    },
  };
  return {
    from() {
      return api;
    },
  };
}

describe("multi print default quantity", () => {
  it("falls back to 2 when the quantity column is missing from the schema cache", async () => {
    let selects = 0;
    const supabase = client({
      select: async () => {
        selects += 1;
        if (selects === 1) {
          return {
            data: null,
            error: {
              code: "PGRST204",
              message: "Could not find the 'multi_print_default_quantity' column of 'label_templates' in the schema cache",
            },
          };
        }
        return { data: { template: indiaPostLabelTemplate() }, error: null };
      },
    });
    const row = await getLabelTemplateRow(supabase as never, "org-a");
    expect(row.multiPrintDefaultQuantity).toBe(2);
    expect(row.template.templateVersion).toBeGreaterThanOrEqual(4);
  });

  it("tells the merchant to apply the migration when saving before the column exists", async () => {
    const supabase = client({
      update: async () => ({
        data: null,
        error: {
          code: "PGRST204",
          message: "Could not find the 'multi_print_default_quantity' column of 'label_templates' in the schema cache",
        },
      }),
    });
    await expect(saveMultiPrintDefaultQuantity(supabase as never, "org-a", 4)).rejects.toMatchObject({
      code: ERROR_CODES.VALIDATION_ERROR,
    });
  });
});
