import type { SupabaseClient } from "@supabase/supabase-js";
import { logError } from "@/lib/logger";
import { effectivePermissions } from "@/lib/permissions/rbac";
import type { SendResult } from "@/modules/mobile/fcm";
import { buildAlertMessage, type AlertDevice, type AlertMessage, type AlertOrder } from "@/modules/mobile/message";
import type { MemberRole } from "@/types/domain";

type AlertRow = { id: string; organization_id: string; order_id: string };
type DeviceRow = AlertDevice & { id: string; organization_id: string; user_id: string; push_token: string };

const one = <T>(value: T | T[] | null | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;

function groupBy<T>(rows: T[], key: (row: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) map.set(key(row), [...(map.get(key(row)) ?? []), row]);
  return map;
}

/** Members who may see orders right now; a phone stays registered after its owner is suspended. */
async function readersByOrganization(admin: SupabaseClient, organizationIds: string[]) {
  const { data, error } = await admin
    .from("organization_members")
    .select("organization_id, user_id, role, extra_permissions, revoked_permissions")
    .in("organization_id", organizationIds)
    .eq("status", "ACTIVE");
  if (error) throw new Error(error.message);
  return new Set(
    (data ?? [])
      .filter((row) =>
        effectivePermissions(row.role as MemberRole, {
          extra: row.extra_permissions as string[] | null,
          revoked: row.revoked_permissions as string[] | null,
        }).includes("orders.read")
      )
      .map((row) => `${row.organization_id}:${row.user_id}`)
  );
}

export async function sendDueOrderAlerts(
  admin: SupabaseClient,
  send: (message: AlertMessage) => Promise<SendResult>,
  now = new Date()
) {
  const { data, error } = await admin.rpc("claim_mobile_order_alerts", { p_limit: 200 });
  if (error) throw new Error(error.message);
  const alerts = (data ?? []) as AlertRow[];
  if (!alerts.length) return { alerts: 0, sent: 0, failed: 0 };

  const organizationIds = [...new Set(alerts.map((row) => row.organization_id))];
  const [devices, orders, readers] = await Promise.all([
    admin
      .from("mobile_devices")
      .select("id, organization_id, user_id, push_token, sound, vibrate, quiet_from, quiet_to")
      .in("organization_id", organizationIds)
      .not("push_token", "is", null),
    admin
      .from("orders")
      .select(
        "id, order_number, total_amount, payment_status, customers(name), shipping_address:addresses!shipping_address_id(city)"
      )
      .in("id", alerts.map((row) => row.order_id)),
    readersByOrganization(admin, organizationIds),
  ]);
  if (devices.error) throw new Error(devices.error.message);
  if (orders.error) throw new Error(orders.error.message);

  const orderById = new Map<string, AlertOrder>(
    (orders.data ?? []).map((row) => [
      row.id as string,
      {
        id: row.id as string,
        order_number: String(row.order_number),
        total_amount: row.total_amount as number | null,
        payment_status: row.payment_status as string | null,
        customerName: (one(row.customers) as { name?: string } | null)?.name ?? null,
        city: (one(row.shipping_address) as { city?: string } | null)?.city ?? null,
      },
    ])
  );
  const devicesByOrganization = groupBy((devices.data ?? []) as DeviceRow[], (row) => row.organization_id);

  let sent = 0;
  let failed = 0;
  const done: string[] = [];
  const gone: string[] = [];
  for (const [organizationId, rows] of groupBy(alerts, (row) => row.organization_id)) {
    const news = rows.flatMap((row) => orderById.get(row.order_id) ?? []);
    const targets = (devicesByOrganization.get(organizationId) ?? []).filter((device) =>
      readers.has(`${organizationId}:${device.user_id}`)
    );
    const results = news.length
      ? await Promise.all(
          targets.map(async (device) => {
            try {
              const result = await send(buildAlertMessage(device.push_token, device, news, now));
              if (result === "gone") gone.push(device.id);
              return result;
            } catch (sendError) {
              logError("mobile_alerts.send_failed", {
                organizationId,
                message: sendError instanceof Error ? sendError.message : "unknown",
              });
              return "retry" as const;
            }
          })
        )
      : [];
    const delivered = results.filter((result) => result === "sent").length;
    const retry = results.filter((result) => result === "retry").length;
    sent += delivered;
    failed += retry;
    // Try again only when nobody got it: a second sound on phones that did would be worse.
    if (!(retry && !delivered)) done.push(...rows.map((row) => row.id));
  }

  if (done.length) {
    const { error: doneError } = await admin
      .from("mobile_order_alerts")
      .update({ sent_at: now.toISOString() })
      .in("id", done);
    if (doneError) throw new Error(doneError.message);
  }
  if (gone.length) await admin.from("mobile_devices").update({ push_token: null }).in("id", gone);
  return { alerts: alerts.length, sent, failed };
}
