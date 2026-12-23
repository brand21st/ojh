import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@/lib/api/errors";
import { decodeCursor, encodeCursor } from "@/modules/merchant-api/dto";
import type { MerchantApiMode } from "@/modules/merchant-api/keys";

export async function writeMerchantApiLog(
  supabase: SupabaseClient,
  input: {
    organizationId: string | null;
    apiKeyId: string | null;
    endpoint: string;
    method: string;
    responseStatus: number;
    durationMs: number;
    requestId: string;
    mode?: MerchantApiMode;
    errorCode?: string | null;
  }
) {
  if (!input.organizationId) return;
  await supabase.from("merchant_api_request_logs").insert({
    organization_id: input.organizationId,
    api_key_id: input.apiKeyId,
    endpoint: input.endpoint,
    method: input.method,
    response_status: input.responseStatus,
    duration_ms: input.durationMs,
    request_id: input.requestId,
    ...(input.mode ? { mode: input.mode } : {}),
    ...(input.errorCode ? { error_code: input.errorCode } : {}),
  });
}

const USAGE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Exact request counts for the last 7 days. */
export async function merchantApiUsage(supabase: SupabaseClient, organizationId: string) {
  const since = new Date(Date.now() - USAGE_WINDOW_MS).toISOString();
  const count = () =>
    supabase
      .from("merchant_api_request_logs")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .gte("created_at", since);
  const [all, errors, test] = await Promise.all([
    count(),
    count().gte("response_status", 400),
    count().eq("mode", "test"),
  ]);
  if (all.error || errors.error || test.error) {
    throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Unable to load API usage.");
  }
  const total = all.count ?? 0;
  const failed = errors.count ?? 0;
  return { window: "7d", total, successful: total - failed, failed, test: test.count ?? 0 };
}

const logQuery = z.object({
  mode: z.enum(["live", "test"]).optional(),
  result: z.enum(["success", "error"]).optional(),
  method: z.enum(["GET", "POST", "PATCH", "DELETE"]).optional(),
  key_id: z.string().uuid().optional(),
  request_id: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
});

/** Request metadata only. Bodies, addresses, and phone numbers are never logged. */
export async function listMerchantApiLogs(supabase: SupabaseClient, organizationId: string, search: URLSearchParams) {
  const query = logQuery.parse(Object.fromEntries([...search].filter(([, value]) => value !== "")));
  let builder = supabase
    .from("merchant_api_request_logs")
    .select("id, response_status, endpoint, method, duration_ms, request_id, created_at, api_key_id, mode, error_code, api_keys(name, key_prefix)")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(query.limit + 1);
  if (query.mode) builder = builder.eq("mode", query.mode);
  if (query.result === "success") builder = builder.lt("response_status", 400);
  if (query.result === "error") builder = builder.gte("response_status", 400);
  if (query.method) builder = builder.eq("method", query.method);
  if (query.key_id) builder = builder.eq("api_key_id", query.key_id);
  if (query.request_id) builder = builder.eq("request_id", query.request_id);
  const cursor = logCursor(query.cursor);
  if (cursor) builder = builder.or(`created_at.lt.${cursor.u},and(created_at.eq.${cursor.u},id.lt.${cursor.i})`);

  const { data, error } = await builder;
  if (error) throw new AppError(ERROR_CODES.PROVIDER_ERROR, "Unable to load API logs.");
  const rows = data ?? [];
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => {
      const key = (Array.isArray(row.api_keys) ? row.api_keys[0] : row.api_keys) as
        | { name: string; key_prefix: string }
        | null
        | undefined;
      return {
        id: row.id,
        endpoint: row.endpoint,
        method: row.method,
        response_status: row.response_status,
        duration_ms: row.duration_ms,
        request_id: row.request_id,
        created_at: row.created_at,
        mode: row.mode,
        error_code: row.error_code,
        key_name: key?.name ?? null,
        key_prefix: key?.key_prefix ?? null,
      };
    }),
    next_cursor: rows.length > query.limit && last ? encodeCursor(last.created_at, last.id) : null,
  };
}

/** The cursor is interpolated into a PostgREST filter, so only a real timestamp and UUID may pass. */
function logCursor(raw: string | undefined) {
  const cursor = decodeCursor(raw);
  if (!cursor) return null;
  const valid = /^[0-9T:.+Z-]+$/.test(cursor.u) && z.string().uuid().safeParse(cursor.i).success;
  if (!valid) throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid cursor.");
  return cursor;
}
