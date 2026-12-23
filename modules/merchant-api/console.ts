import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { z } from "zod";
import type { MerchantApiKeyContext } from "@/modules/merchant-api/auth";
import { runMerchantRequest } from "@/modules/merchant-api/handle";
import { MERCHANT_API_SCOPES } from "@/modules/merchant-api/scopes";

export const consoleRequestSchema = z
  .object({
    method: z.enum(["GET", "POST", "PATCH", "DELETE"]),
    // Path segments and an optional query only: no scheme, host, dots, or encoded separators.
    path: z
      .string()
      .max(500)
      .regex(/^\/[A-Za-z0-9_\-/]+(\?[A-Za-z0-9_\-.:=&+%]*)?$/, "Enter a Merchant API path such as /orders."),
    body: z.unknown().optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

/**
 * Runs one developer console request. The context is always test mode, so the console can never
 * create a real order or an India Post booking, whatever the browser sends.
 */
export async function runConsoleRequest(
  supabase: SupabaseClient,
  tenant: { organizationId: string; organizationName: string; userId: string },
  raw: unknown
) {
  const input = consoleRequestSchema.parse(raw);
  const url = new URL(`https://console.postbus.invalid/api/merchant/v1${input.path}`);
  const slugs = url.pathname.replace("/api/merchant/v1", "").split("/").filter(Boolean);
  const hasBody = input.method !== "GET" && input.body !== undefined;
  const headers = new Headers();
  if (hasBody) headers.set("Content-Type", "application/json");
  if (input.idempotencyKey) headers.set("Idempotency-Key", input.idempotencyKey);
  const ctx: MerchantApiKeyContext = {
    apiKeyId: null,
    mode: "test",
    organizationId: tenant.organizationId,
    organizationName: tenant.organizationName,
    accountStatus: "ACTIVE",
    scopes: [...MERCHANT_API_SCOPES],
    keyPrefix: "console",
    createdBy: tenant.userId,
  };
  const started = Date.now();
  const response = await runMerchantRequest(
    new NextRequest(url, {
      method: input.method,
      headers,
      ...(hasBody ? { body: JSON.stringify(input.body) } : {}),
    }),
    slugs,
    supabase,
    ctx
  );
  const contentType = response.headers.get("content-type") ?? "";
  const isPdf = contentType.includes("application/pdf");
  return {
    status: response.status,
    duration_ms: Date.now() - started,
    content_type: contentType,
    body: isPdf ? null : await response.json().catch(() => null),
    pdf_base64: isPdf ? Buffer.from(await response.arrayBuffer()).toString("base64") : null,
  };
}
