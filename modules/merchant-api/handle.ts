import type { NextRequest } from "next/server";
import { ZodError } from "zod";
import { createRequestId, logError } from "@/lib/logger";
import { createAdminClient, hasAdminClient } from "@/lib/supabase/admin";
import { authenticateMerchantApiKey, requireMerchantScope, type MerchantApiKeyContext } from "@/modules/merchant-api/auth";
import { isMerchantApiOpenForOrg, isMerchantSandboxOpen } from "@/modules/merchant-api/flags";
import { MerchantApiError, MERCHANT_ERROR_CODES } from "@/modules/merchant-api/errors";
import {
  beginIdempotency,
  completeIdempotency,
  failIdempotency,
  fingerprintBody,
  requireIdempotencyKey,
} from "@/modules/merchant-api/idempotency";
import { writeMerchantApiLog } from "@/modules/merchant-api/logs";
import { createMerchantOrder, getMerchantOrder, listMerchantOrders, patchMerchantOrder } from "@/modules/merchant-api/orders";
import { merchantIdentity, merchantPublicSchema } from "@/modules/merchant-api/public-contract";
import {
  assertPayloadSize,
  clientIp,
  consumeMerchantRate,
  MERCHANT_PAYLOAD_LIMITS,
  MERCHANT_RATE_LIMITS,
} from "@/modules/merchant-api/rate-limit";
import { lookupMerchantPincode, quoteMerchantRate, quoteSandboxRate } from "@/modules/merchant-api/rates";
import { merchantFail, merchantOk } from "@/modules/merchant-api/response";
import * as sandbox from "@/modules/merchant-api/sandbox";
import { merchantBulkOrdersSchema } from "@/modules/merchant-api/schema";
import {
  bookMerchantOrder,
  getMerchantLabel,
  getMerchantShipment,
  getMerchantTracking,
  listMerchantShipments,
} from "@/modules/merchant-api/shipments";
import { dispatchMerchantWebhooks } from "@/modules/merchant-api/webhook-routes";

/** Test keys use the sandbox store; live keys use real orders and India Post. Same signatures. */
const LIVE = {
  createMerchantOrder,
  getMerchantOrder,
  listMerchantOrders,
  patchMerchantOrder,
  bookMerchantOrder,
  getMerchantShipment,
  listMerchantShipments,
  getMerchantTracking,
  getMerchantLabel,
};

/** Test and live handlers take the same arguments; their response fields differ slightly (for example `test: true`). */
type MerchantBackend = {
  [Name in keyof typeof LIVE]: (
    ...args: Parameters<(typeof LIVE)[Name]>
  ) => Promise<
    Name extends "getMerchantLabel"
      ? Response
      : Name extends "createMerchantOrder"
        ? { duplicate: boolean; order: object }
        : unknown
  >;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function routeTemplate(method: string, slugs: string[]) {
  const parts = slugs.map((part) => (UUID.test(part) ? ":id" : /^\d{6}$/.test(part) ? ":pincode" : part));
  return `${method} /${parts.join("/")}`;
}

async function readJson(request: Request) {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new MerchantApiError(MERCHANT_ERROR_CODES.VALIDATION_ERROR, "Request body must be JSON.");
  }
}

async function withIdempotency<T>(
  supabase: ReturnType<typeof createAdminClient>,
  organizationId: string,
  operation: string,
  headerValue: string,
  body: unknown,
  run: () => Promise<T>
): Promise<{ data: T; replayed: boolean }> {
  const started = await beginIdempotency(supabase, organizationId, operation, headerValue, fingerprintBody(body));
  if (started.replay != null) return { data: started.replay as T, replayed: true };
  try {
    const data = await run();
    await completeIdempotency(supabase, organizationId, operation, headerValue, data);
    return { data, replayed: false };
  } catch (error) {
    await failIdempotency(supabase, organizationId, operation, headerValue);
    throw error;
  }
}

function rateId(ctx: MerchantApiKeyContext) {
  return ctx.apiKeyId ?? `console:${ctx.organizationId}`;
}

async function bulkCreate(supabase: ReturnType<typeof createAdminClient>, ctx: MerchantApiKeyContext, raw: unknown) {
  const body = merchantBulkOrdersSchema.parse(raw);
  await consumeMerchantRate(
    supabase,
    `bulk:${rateId(ctx)}`,
    MERCHANT_RATE_LIMITS.bulkRowsPerKey.limit,
    MERCHANT_RATE_LIMITS.bulkRowsPerKey.windowMs
  );
  const results = [];
  for (let index = 0; index < body.orders.length; index += 1) {
    try {
      const created = await (ctx.mode === "test" ? sandbox : LIVE).createMerchantOrder(supabase, ctx, body.orders[index]);
      results.push({
        index,
        success: true,
        duplicate: created.duplicate,
        order: created.order,
      });
    } catch (error) {
      if (error instanceof ZodError) {
        results.push({
          index,
          success: false,
          error: {
            code: MERCHANT_ERROR_CODES.VALIDATION_ERROR,
            message: "Request validation failed",
            details: error.issues.map((issue) => ({
              field: issue.path.map(String).join("."),
              message: issue.message,
            })),
          },
        });
        continue;
      }
      if (error instanceof MerchantApiError) {
        results.push({
          index,
          success: false,
          error: { code: error.code, message: error.message, details: error.details },
        });
        continue;
      }
      results.push({
        index,
        success: false,
        error: { code: MERCHANT_ERROR_CODES.INTERNAL_ERROR, message: "Unable to create order.", details: [] },
      });
    }
  }
  return { results };
}

async function errorCodeOf(response: Response) {
  const body = (await response.clone().json().catch(() => null)) as { error?: { code?: string } } | null;
  return body?.error?.code ?? null;
}

export async function handleMerchantV1(request: NextRequest, slugs: string[]) {
  const requestId = createRequestId();
  try {
    if (!hasAdminClient()) {
      throw new MerchantApiError(
        MERCHANT_ERROR_CODES.UPSTREAM_SERVICE_UNAVAILABLE,
        "Merchant API is not configured."
      );
    }
    const supabase = createAdminClient();
    let ctx: MerchantApiKeyContext;
    try {
      ctx = await authenticateMerchantApiKey(supabase, request);
    } catch (error) {
      if (error instanceof MerchantApiError && error.code === MERCHANT_ERROR_CODES.INVALID_API_KEY) {
        await consumeMerchantRate(
          supabase,
          `authfail:${clientIp(request)}`,
          MERCHANT_RATE_LIMITS.authFailuresPerIp.limit,
          MERCHANT_RATE_LIMITS.authFailuresPerIp.windowMs
        ).catch(() => undefined);
      }
      throw error;
    }
    return await runMerchantRequest(request, slugs, supabase, ctx, requestId);
  } catch (error) {
    if (!(error instanceof MerchantApiError)) {
      logError("merchant_api.error", {
        requestId,
        endpoint: routeTemplate(request.method.toUpperCase(), slugs),
        message: error instanceof Error ? error.message : "unknown",
      });
    }
    return merchantFail(error, requestId);
  }
}

/** Runs one request for an already authenticated caller (an API key or the developer console). */
export async function runMerchantRequest(
  request: NextRequest,
  slugs: string[],
  supabase: ReturnType<typeof createAdminClient>,
  ctx: MerchantApiKeyContext,
  requestId = createRequestId()
): Promise<Response> {
  const started = Date.now();
  const method = request.method.toUpperCase();
  const endpoint = routeTemplate(method, slugs);
  const isTest = ctx.mode === "test";
  const backend: MerchantBackend = isTest ? sandbox : LIVE;
  // Test and live calls may reuse the same Idempotency-Key without seeing each other's responses.
  const operation = (name: string) => (isTest ? `test.${name}` : name);
  let status = 500;
  let errorCode: string | null = null;

  try {
    if (isTest ? !isMerchantSandboxOpen() : !isMerchantApiOpenForOrg(ctx.organizationId)) {
      throw new MerchantApiError(
        MERCHANT_ERROR_CODES.MERCHANT_API_DISABLED,
        isTest ? "Test mode is not available right now." : "Merchant API is not enabled for this workspace."
      );
    }

    await consumeMerchantRate(
      supabase,
      `key:${rateId(ctx)}`,
      MERCHANT_RATE_LIMITS.generalPerKey.limit,
      MERCHANT_RATE_LIMITS.generalPerKey.windowMs
    );
    await consumeMerchantRate(
      supabase,
      `${isTest ? "org-test" : "org"}:${ctx.organizationId}`,
      MERCHANT_RATE_LIMITS.generalPerOrg.limit,
      MERCHANT_RATE_LIMITS.generalPerOrg.windowMs
    );

    const [root, second, third] = slugs;

    if (method === "GET" && root === "me" && !second) {
      const body = merchantIdentity(ctx);
      status = 200;
      return merchantOk(body, requestId);
    }

    if (method === "GET" && root === "meta" && second === "schema" && !third) {
      status = 200;
      return merchantOk(merchantPublicSchema(), requestId);
    }

    if (method === "POST" && root === "orders" && second === "bulk" && !third) {
      requireMerchantScope(ctx, "orders:write");
      assertPayloadSize(request, MERCHANT_PAYLOAD_LIMITS.bulkBytes);
      const payload = await readJson(request);
      const idempotencyKey = requireIdempotencyKey(request);
      const result = await withIdempotency(supabase, ctx.organizationId, operation("orders.bulk"), idempotencyKey, payload, () =>
        bulkCreate(supabase, ctx, payload)
      );
      status = 200;
      return merchantOk(result.data, requestId);
    }

    if (method === "POST" && root === "orders" && !second) {
      requireMerchantScope(ctx, "orders:write");
      assertPayloadSize(request, MERCHANT_PAYLOAD_LIMITS.defaultBytes);
      const payload = await readJson(request);
      const idempotencyKey = requireIdempotencyKey(request);
      const result = await withIdempotency(supabase, ctx.organizationId, operation("orders.create"), idempotencyKey, payload, () =>
        backend.createMerchantOrder(supabase, ctx, payload)
      );
      status = 201;
      return merchantOk(result.data.order ?? result.data, requestId, result.replayed ? 200 : 201);
    }

    if (method === "GET" && root === "orders" && !second) {
      requireMerchantScope(ctx, "orders:read");
      const data = await backend.listMerchantOrders(supabase, ctx, request.nextUrl.searchParams);
      status = 200;
      return merchantOk(data, requestId);
    }

    if (method === "GET" && root === "orders" && second && UUID.test(second) && !third) {
      requireMerchantScope(ctx, "orders:read");
      const data = await backend.getMerchantOrder(supabase, ctx, second);
      status = 200;
      return merchantOk(data, requestId);
    }

    if (method === "PATCH" && root === "orders" && second && UUID.test(second) && !third) {
      requireMerchantScope(ctx, "orders:write");
      assertPayloadSize(request, MERCHANT_PAYLOAD_LIMITS.defaultBytes);
      const payload = await readJson(request);
      const data = await backend.patchMerchantOrder(supabase, ctx, second, payload);
      status = 200;
      return merchantOk(data, requestId);
    }

    if (method === "POST" && root === "orders" && second && UUID.test(second) && third === "book") {
      requireMerchantScope(ctx, "shipments:book");
      await consumeMerchantRate(
        supabase,
        `book:${rateId(ctx)}`,
        MERCHANT_RATE_LIMITS.bookingPerKey.limit,
        MERCHANT_RATE_LIMITS.bookingPerKey.windowMs
      );
      const payload = await readJson(request);
      const idempotencyKey = requireIdempotencyKey(request);
      const result = await withIdempotency(
        supabase,
        ctx.organizationId,
        operation("orders.book"),
        idempotencyKey,
        { orderId: second, payload },
        () => backend.bookMerchantOrder(supabase, ctx, second, payload)
      );
      status = 202;
      return merchantOk(result.data, requestId, result.replayed ? 200 : 202);
    }

    if (method === "GET" && root === "shipments" && !second) {
      requireMerchantScope(ctx, "shipments:read");
      const data = await backend.listMerchantShipments(supabase, ctx, request.nextUrl.searchParams);
      status = 200;
      return merchantOk(data, requestId);
    }

    if (method === "GET" && root === "shipments" && second && UUID.test(second) && !third) {
      requireMerchantScope(ctx, "shipments:read");
      const data = await backend.getMerchantShipment(supabase, ctx, second);
      status = 200;
      return merchantOk(data, requestId);
    }

    if (method === "GET" && root === "shipments" && second && UUID.test(second) && third === "tracking") {
      requireMerchantScope(ctx, "tracking:read");
      const data = await backend.getMerchantTracking(supabase, ctx, second);
      status = 200;
      return merchantOk(data, requestId);
    }

    if (method === "GET" && root === "shipments" && second && UUID.test(second) && third === "label") {
      requireMerchantScope(ctx, "labels:read");
      const response = await backend.getMerchantLabel(supabase, ctx, second);
      status = 200;
      response.headers.set("X-Request-Id", requestId);
      return response;
    }

    if (method === "POST" && root === "rates" && !second) {
      requireMerchantScope(ctx, "rates:read");
      const payload = await readJson(request);
      if (!isTest) {
        await consumeMerchantRate(
          supabase,
          `rates:${ctx.organizationId}`,
          MERCHANT_RATE_LIMITS.ratesPerOrg.limit,
          MERCHANT_RATE_LIMITS.ratesPerOrg.windowMs
        );
      }
      const data = isTest ? quoteSandboxRate(payload) : await quoteMerchantRate(supabase, ctx, payload);
      status = 200;
      return merchantOk(data, requestId);
    }

    if (method === "GET" && root === "pincodes" && second && !third) {
      requireMerchantScope(ctx, "rates:read");
      await consumeMerchantRate(
        supabase,
        `pincodes:${ctx.organizationId}`,
        MERCHANT_RATE_LIMITS.pincodesPerOrg.limit,
        MERCHANT_RATE_LIMITS.pincodesPerOrg.windowMs
      );
      const data = await lookupMerchantPincode(second);
      status = 200;
      return merchantOk(data, requestId);
    }

    if (root === "sandbox") {
      if (!isTest) {
        throw new MerchantApiError(MERCHANT_ERROR_CODES.RESOURCE_NOT_FOUND, "Sandbox routes need a pb_test_ key.");
      }
      if (method === "POST" && second === "shipments" && third && UUID.test(third) && slugs[3] === "advance" && !slugs[4]) {
        requireMerchantScope(ctx, "shipments:book");
        const data = await sandbox.advanceSandboxShipment(supabase, ctx, third, await readJson(request));
        status = 200;
        return merchantOk(data, requestId);
      }
      if (method === "DELETE" && second === "data" && !third) {
        requireMerchantScope(ctx, "orders:write");
        const data = await sandbox.clearSandboxData(supabase, ctx);
        status = 200;
        return merchantOk(data, requestId);
      }
    }

    const webhook = await dispatchMerchantWebhooks(request, supabase, ctx, method, slugs);
    if (webhook) {
      if (webhook.status === 404 && webhook.data == null) {
        throw new MerchantApiError(MERCHANT_ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown Merchant API route.");
      }
      status = webhook.status;
      return merchantOk(webhook.data, requestId, webhook.status);
    }

    throw new MerchantApiError(MERCHANT_ERROR_CODES.RESOURCE_NOT_FOUND, "Unknown Merchant API route.");
  } catch (error) {
    const response = merchantFail(error, requestId);
    status = response.status;
    errorCode = await errorCodeOf(response);
    if (!(error instanceof MerchantApiError) && !(error instanceof ZodError)) {
      logError("merchant_api.error", {
        requestId,
        endpoint,
        message: error instanceof Error ? error.message : "unknown",
      });
    }
    return response;
  } finally {
    void writeMerchantApiLog(supabase, {
      organizationId: ctx.organizationId,
      apiKeyId: ctx.apiKeyId,
      endpoint,
      method,
      responseStatus: status,
      durationMs: Date.now() - started,
      requestId,
      mode: ctx.mode,
      errorCode,
    });
  }
}
