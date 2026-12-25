import type { SupabaseClient } from "@supabase/supabase-js";
import { logError, logInfo } from "@/lib/logger";
import { indiaPostSessionUrl } from "@/modules/india-post/endpoints";
import { indiaPostTimeoutSignal } from "@/modules/india-post/http";
import type { ServiceNotice } from "@/types/service-status";

const SERVICE = "india_post";
const COLUMNS = "status, since, last_down_at, pending_count, pending_since, checked_at";
const PROBE_TIMEOUT_MS = 10_000;
/** Checks in a row before the status changes, so one slow reply does not show a notice. */
const CHECKS_TO_CHANGE = { down: 3, up: 2 } as const;
/** Cron runs can overlap. Two checks seconds apart must not count as two minutes of downtime. */
const MIN_CHECK_GAP_MS = 45_000;
/** Older than this, the cron is not checking, so the saved status says nothing about now. */
const STALE_MS = 15 * 60_000;
/** Longest wait before a failed booking is retried (FIRST_BARCODE_REQUEUE_WAITS_MS). */
const RECOVERED_NOTICE_MS = 2 * 60 * 60_000;

export type ServiceHealthRow = {
  status: "up" | "down";
  since: string;
  last_down_at: string | null;
  pending_count: number;
  pending_since: string | null;
  checked_at: string;
};

/**
 * Asks the login address for a reply without signing in. Any reply counts, including "not allowed":
 * it proves the server is there. No reply, or a gateway saying the server behind it is down, does not.
 */
export async function indiaPostAnswers() {
  try {
    const response = await fetch(indiaPostSessionUrl("PRODUCTION", "/access/login"), {
      cache: "no-store",
      signal: indiaPostTimeoutSignal(PROBE_TIMEOUT_MS),
    });
    return ![502, 503, 504].includes(response.status);
  } catch {
    return false;
  }
}

export function nextServiceHealth(row: ServiceHealthRow | null, answers: boolean, now: Date): ServiceHealthRow {
  const at = now.toISOString();
  const current: ServiceHealthRow = row ?? {
    status: "up",
    since: at,
    last_down_at: null,
    pending_count: 0,
    pending_since: null,
    checked_at: at,
  };
  const seen = answers ? "up" : "down";
  if (seen === current.status) return { ...current, pending_count: 0, pending_since: null, checked_at: at };

  const pendingCount = current.pending_count + 1;
  const pendingSince = current.pending_since ?? at;
  if (pendingCount < CHECKS_TO_CHANGE[seen]) {
    return { ...current, pending_count: pendingCount, pending_since: pendingSince, checked_at: at };
  }
  return {
    status: seen,
    since: pendingSince,
    last_down_at: seen === "down" ? pendingSince : current.since,
    pending_count: 0,
    pending_since: null,
    checked_at: at,
  };
}

async function readRow(supabase: SupabaseClient) {
  const { data, error } = await supabase.from("service_health").select(COLUMNS).eq("service", SERVICE).maybeSingle();
  if (error) throw new Error(error.message);
  return data as ServiceHealthRow | null;
}

/** Run by the booking cron each minute. Never throws: bookings must not depend on it. */
export async function checkIndiaPostHealth(supabase: SupabaseClient) {
  try {
    const row = await readRow(supabase);
    if (row && Date.now() - Date.parse(row.checked_at) < MIN_CHECK_GAP_MS) return;
    const next = nextServiceHealth(row, await indiaPostAnswers(), new Date());
    const { error } = await supabase.from("service_health").upsert({ service: SERVICE, ...next }, { onConflict: "service" });
    if (error) throw new Error(error.message);
    if (next.status !== (row?.status ?? "up")) logInfo("india_post.health_changed", { status: next.status, since: next.since });
  } catch (error) {
    logError("india_post.health_check_failed", { message: error instanceof Error ? error.message : "unknown" });
  }
}

export function serviceNotice(row: ServiceHealthRow | null, now: Date): ServiceNotice | null {
  if (!row || now.getTime() - Date.parse(row.checked_at) > STALE_MS) return null;
  if (row.status === "down") return { state: "down", since: row.since };
  if (!row.last_down_at || now.getTime() - Date.parse(row.since) > RECOVERED_NOTICE_MS) return null;
  return { state: "recovered", since: row.since, downSince: row.last_down_at };
}

/** A notice is a courtesy: when the status cannot be read, the dashboard shows none. */
export async function loadIndiaPostNotice(supabase: SupabaseClient) {
  try {
    return serviceNotice(await readRow(supabase), new Date());
  } catch (error) {
    logError("india_post.health_read_failed", { message: error instanceof Error ? error.message : "unknown" });
    return null;
  }
}
